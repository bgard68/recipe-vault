using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Recipes in a Cosmos DB container partitioned by <c>/userId</c>. Every call names the partition,
/// so one user's request can never read or change another user's documents. Point reads and
/// deletes use the stream API, where "not found" is a status code rather than an exception;
/// any other failure status throws <see cref="CosmosException"/> for the global handler (429 and
/// 503 keep their status; anything else is a 500).
/// Updates replace with <c>If-Match</c> on the ETag that was read (412 means someone else changed
/// it), and a conditional delete does the same; every single-recipe read and write returns the
/// document's ETag (Cosmos gives it quoted, a strong HTTP entity tag as it stands); imports are
/// one transactional batch in the user's partition. The user's "samples added" marker
/// (<see cref="SamplesMarker"/>) and Idempotency-Key records (<see cref="CosmosIdempotencyStore"/>)
/// live in the same partition and are invisible to every recipe operation (<see cref="ReservedIds"/>).
/// </summary>
public sealed class CosmosRecipeRepository(Container container, TimeProvider clock) : IRecipeRepository
{
    /// <summary>A transactional batch holds at most 100 operations; seeding adds one for the marker.</summary>
    private const int MaxBatchOperations = 100;

    public string Backend => StorageBackends.Cosmos;

    public async Task<IReadOnlyList<Recipe>> ListByUserAsync(string userId, CancellationToken cancellationToken)
    {
        // Recipes have no docType; the samples marker and key records do, so they are never listed as recipes.
        var query = new QueryDefinition(
                "SELECT * FROM c WHERE c.userId = @userId AND NOT IS_DEFINED(c.docType) ORDER BY c.updatedAt DESC")
            .WithParameter("@userId", userId);
        var options = new QueryRequestOptions { PartitionKey = new PartitionKey(userId) };

        var recipes = new List<Recipe>();
        using var iterator = container.GetItemQueryIterator<Recipe>(query, requestOptions: options);
        while (iterator.HasMoreResults)
        {
            var page = await iterator.ReadNextAsync(cancellationToken);
            recipes.AddRange(page);
        }

        return recipes;
    }

    public async Task<Recipe?> GetByIdAsync(string userId, string id, CancellationToken cancellationToken)
    {
        if (ReservedIds.IsReserved(id))
        {
            return null;
        }

        using var response = await container.ReadItemStreamAsync(id, new PartitionKey(userId), cancellationToken: cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        return await JsonSerializer.DeserializeAsync<Recipe>(response.Content, RecipeJson.Options, cancellationToken);
    }

    public async Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken)
    {
        if (ReservedIds.IsReserved(id))
        {
            return null;
        }

        using var response = await container.ReadItemStreamAsync(id, new PartitionKey(userId), cancellationToken: cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        var recipe = await JsonSerializer.DeserializeAsync<Recipe>(response.Content, RecipeJson.Options, cancellationToken)
            ?? throw new InvalidDataException("Cosmos DB returned an empty recipe document.");
        var etag = response.Headers.ETag
            ?? throw new InvalidDataException("Cosmos DB returned a recipe without an ETag.");
        return new VersionedRecipe(recipe, etag);
    }

    public async Task<VersionedRecipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken)
    {
        // Recipe ids are server-generated, so this cannot happen through the API; it guards the
        // marker against a future caller that passes an id through.
        if (ReservedIds.IsReserved(recipe.Id))
        {
            throw new ArgumentException("That recipe id is reserved.", nameof(recipe));
        }

        var response = await container.UpsertItemAsync(recipe, new PartitionKey(recipe.UserId), cancellationToken: cancellationToken);
        var etag = response.ETag ?? throw new InvalidDataException("Cosmos DB saved a recipe without returning an ETag.");
        return new VersionedRecipe(response.Resource ?? recipe, etag);
    }

    public async Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, CancellationToken cancellationToken)
    {
        if (ReservedIds.IsReserved(recipe.Id))
        {
            return ReplaceOutcome.NotFound;
        }

        using var body = new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(recipe, RecipeJson.Options));
        var options = new ItemRequestOptions { IfMatchEtag = version };
        using var response = await container.ReplaceItemStreamAsync(
            body, recipe.Id, new PartitionKey(recipe.UserId), options, cancellationToken);
        if (response.StatusCode == HttpStatusCode.PreconditionFailed)
        {
            return ReplaceOutcome.Conflict;
        }

        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return ReplaceOutcome.NotFound;
        }

        response.EnsureSuccessStatusCode();
        var etag = response.Headers.ETag
            ?? throw new InvalidDataException("Cosmos DB replaced a recipe without returning an ETag.");
        return ReplaceOutcome.Replaced(recipe, etag);
    }

    public async Task<IReadOnlyList<Recipe>> AddRangeAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken)
    {
        if (recipes.Count == 0)
        {
            return recipes;
        }

        // One transactional batch per partition (the user): Cosmos commits every create or none.
        // A batch holds at most 100 operations and 2 MB; an import is capped at 100 recipes and a
        // 1 MiB request body.
        var batch = container.CreateTransactionalBatch(new PartitionKey(userId));
        foreach (var recipe in recipes)
        {
            if (recipe.UserId != userId)
            {
                throw new ArgumentException("Every recipe in the batch must belong to the given user.", nameof(recipes));
            }

            batch.CreateItem(recipe);
        }

        using var response = await batch.ExecuteAsync(cancellationToken);
        // Keeps the status, so a throttled or unavailable import is a 429 or 503, not a 500.
        ThrowIfBatchFailed(response, $"an import of {recipes.Count} new recipes");

        return recipes;
    }

    public async Task<IReadOnlyList<VersionedRecipe>?> AddRangeIfAbsentAsync(
        string userId,
        IReadOnlyList<Recipe> recipes,
        CancellationToken cancellationToken)
    {
        if (recipes.Count == 0)
        {
            return [];
        }

        // As AddRangeAsync: one transactional batch of creates, all or none (at most 100
        // operations and 2 MB). A create that finds its id taken fails the batch with 409.
        var batch = container.CreateTransactionalBatch(new PartitionKey(userId));
        foreach (var recipe in recipes)
        {
            if (recipe.UserId != userId || ReservedIds.IsReserved(recipe.Id))
            {
                throw new ArgumentException("Every recipe in the batch must belong to the given user and have a recipe id.", nameof(recipes));
            }

            batch.CreateItem(recipe);
        }

        using var response = await batch.ExecuteAsync(cancellationToken);
        if (response.StatusCode == HttpStatusCode.Conflict)
        {
            return null;
        }

        ThrowIfBatchFailed(response, $"a keyed save of {recipes.Count} new recipes");
        return recipes
            .Select((recipe, index) => new VersionedRecipe(
                recipe,
                response[index].ETag ?? throw new InvalidDataException("Cosmos DB saved a recipe without returning an ETag.")))
            .ToList();
    }

    public async Task<IReadOnlyList<Recipe>> GetManyAsync(string userId, IReadOnlyList<string> ids, CancellationToken cancellationToken)
    {
        var wanted = ids.Where(id => !ReservedIds.IsReserved(id)).Distinct(StringComparer.Ordinal).ToList();
        if (wanted.Count == 0)
        {
            return [];
        }

        // One query in the user's partition; recipes only (no docType).
        var query = new QueryDefinition(
                "SELECT * FROM c WHERE c.userId = @userId AND ARRAY_CONTAINS(@ids, c.id) AND NOT IS_DEFINED(c.docType)")
            .WithParameter("@userId", userId)
            .WithParameter("@ids", wanted);
        var options = new QueryRequestOptions { PartitionKey = new PartitionKey(userId) };
        var found = new Dictionary<string, Recipe>(StringComparer.Ordinal);
        using var iterator = container.GetItemQueryIterator<Recipe>(query, requestOptions: options);
        while (iterator.HasMoreResults)
        {
            foreach (var recipe in await iterator.ReadNextAsync(cancellationToken))
            {
                found[recipe.Id] = recipe;
            }
        }

        return wanted.Where(found.ContainsKey).Select(id => found[id]).ToList();
    }

    public async Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken) =>
        await DeleteCoreAsync(userId, id, version: null, cancellationToken) == DeleteStatus.Deleted;

    public Task<DeleteStatus> DeleteIfMatchAsync(string userId, string id, string version, CancellationToken cancellationToken) =>
        DeleteCoreAsync(userId, id, version, cancellationToken);

    /// <summary>A delete, conditional on the ETag when <paramref name="version"/> is given (412 is a conflict).</summary>
    private async Task<DeleteStatus> DeleteCoreAsync(string userId, string id, string? version, CancellationToken cancellationToken)
    {
        if (ReservedIds.IsReserved(id))
        {
            return DeleteStatus.NotFound;
        }

        var options = version is null ? null : new ItemRequestOptions { IfMatchEtag = version };
        using var response = await container.DeleteItemStreamAsync(id, new PartitionKey(userId), options, cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return DeleteStatus.NotFound;
        }

        if (response.StatusCode == HttpStatusCode.PreconditionFailed)
        {
            return DeleteStatus.Conflict;
        }

        response.EnsureSuccessStatusCode();
        return DeleteStatus.Deleted;
    }

    public async Task<bool> SeedSamplesOnceAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken)
    {
        RequireSampleBatch(userId, samples);
        var partition = new PartitionKey(userId);

        for (var attempt = 1; ; attempt++)
        {
            try
            {
                return await SeedAttemptAsync(userId, samples, partition, cancellationToken);
            }
            catch (Exception ex) when (attempt < SeedAttempts && IsRequestTimeout(ex))
            {
                // A 408 means Cosmos DB did not answer in time, not that the batch failed: it may
                // or may not have committed. Running the whole attempt once more is safe either way.
                // If it committed, the attempt finds the marker and returns false (already seeded);
                // if it did not, the attempt seeds now. Only one retry, and only for 408: every
                // other failure, and a second 408, still reaches the caller.
                continue;
            }
        }
    }

    /// <summary>One try at a first 408, then the 408 goes to the caller (see SeedSamplesOnceAsync).</summary>
    private const int SeedAttempts = 2;

    /// <summary>
    /// A 408 from any step of an attempt: the batch's own status (<see cref="CosmosBatchException"/>),
    /// or a read or query the SDK throws for (<see cref="CosmosException"/>).
    /// </summary>
    private static bool IsRequestTimeout(Exception ex) => ex switch
    {
        CosmosBatchException batch => batch.StatusCode == HttpStatusCode.RequestTimeout,
        CosmosException cosmos => cosmos.StatusCode == HttpStatusCode.RequestTimeout,
        _ => false,
    };

    /// <summary>
    /// Reads the marker and, if it is missing, writes it together with the missing samples in one
    /// all-or-nothing batch. Safe to run again after any outcome: the marker makes it once-only.
    /// </summary>
    private async Task<bool> SeedAttemptAsync(string userId, IReadOnlyList<Recipe> samples, PartitionKey partition, CancellationToken cancellationToken)
    {
        // A point read (1 RU) on every list; after the first list it is the only extra cost.
        using (var marker = await container.ReadItemStreamAsync(SamplesMarker.MarkerId, partition, cancellationToken: cancellationToken))
        {
            if (marker.StatusCode != HttpStatusCode.NotFound)
            {
                marker.EnsureSuccessStatusCode();
                return false;
            }
        }

        // Never overwrite a recipe the user already has under a sample's id.
        var existing = await ExistingIdsAsync(userId, samples.Select(s => s.Id).ToList(), cancellationToken);

        // The marker and the missing samples commit together or not at all. Creating the marker
        // (not upserting it) is what makes this once-only: if a concurrent request created it
        // first, this batch fails with 409 and writes nothing.
        var batch = container.CreateTransactionalBatch(partition)
            .CreateItem(SamplesMarker.For(userId, IsoTimestamp.Format(clock.GetUtcNow())));
        foreach (var sample in samples.Where(s => !existing.Contains(s.Id)))
        {
            batch.CreateItem(sample);
        }

        using var response = await batch.ExecuteAsync(cancellationToken);
        if (response.StatusCode == HttpStatusCode.Conflict)
        {
            return false;
        }

        ThrowIfBatchFailed(response, $"the samples for a new account ({samples.Count} recipes)");
        return true;
    }

    public async Task RestoreSamplesAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken)
    {
        RequireSampleBatch(userId, samples);
        var batch = container.CreateTransactionalBatch(new PartitionKey(userId))
            .UpsertItem(SamplesMarker.For(userId, IsoTimestamp.Format(clock.GetUtcNow())));
        foreach (var sample in samples)
        {
            batch.UpsertItem(sample);
        }

        using var response = await batch.ExecuteAsync(cancellationToken);
        ThrowIfBatchFailed(response, $"the restore of {samples.Count} sample recipes");
    }

    /// <summary>Which of <paramref name="ids"/> the user already has: one query, in the user's partition.</summary>
    private async Task<HashSet<string>> ExistingIdsAsync(string userId, IReadOnlyList<string> ids, CancellationToken cancellationToken)
    {
        var found = new HashSet<string>(StringComparer.Ordinal);
        if (ids.Count == 0)
        {
            return found;
        }

        var query = new QueryDefinition("SELECT VALUE c.id FROM c WHERE c.userId = @userId AND ARRAY_CONTAINS(@ids, c.id)")
            .WithParameter("@userId", userId)
            .WithParameter("@ids", ids);
        var options = new QueryRequestOptions { PartitionKey = new PartitionKey(userId) };
        using var iterator = container.GetItemQueryIterator<string>(query, requestOptions: options);
        while (iterator.HasMoreResults)
        {
            var page = await iterator.ReadNextAsync(cancellationToken);
            found.UnionWith(page);
        }

        return found;
    }

    private static void RequireSampleBatch(string userId, IReadOnlyList<Recipe> samples)
    {
        if (samples.Count + 1 > MaxBatchOperations)
        {
            throw new ArgumentException(
                $"At most {MaxBatchOperations - 1} samples fit in one transactional batch with the marker.", nameof(samples));
        }

        if (samples.Any(s => s.UserId != userId || ReservedIds.IsReserved(s.Id)))
        {
            throw new ArgumentException("Every sample must belong to the given user and have a recipe id.", nameof(samples));
        }
    }

    /// <summary>
    /// Status and activity id only (see <see cref="CosmosBatchException"/>), and the status is kept,
    /// so a throttled (429) or unavailable (503) batch is reported as such rather than as a 500.
    /// </summary>
    private static void ThrowIfBatchFailed(TransactionalBatchResponse response, string what) =>
        CosmosBatchException.ThrowIfFailed(response, what);
}
