using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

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
/// Seeding and restoring the samples is <see cref="CosmosSampleStore"/>'s job; this delegates to it.
/// </summary>
public sealed class CosmosRecipeRepository(Container container, TimeProvider clock) : IRecipeRepository
{
    private readonly SizeCheckQueue _sizeChecks = new(clock);
    private readonly CosmosSampleStore _samples = new(container, clock);

    public string Backend => StorageBackends.Cosmos;

    public async Task<IReadOnlyList<VersionedRecipe>> ListVersionedByUserAsync(string userId, CancellationToken cancellationToken)
    {
        // Recipes have no docType; every other kind of document does, so none is listed as a recipe.
        var query = new QueryDefinition(
                "SELECT * FROM c WHERE c.userId = @userId AND NOT IS_DEFINED(c.docType) ORDER BY c.updatedAt DESC")
            .WithParameter("@userId", userId);
        return await CosmosVersionedQuery.RunAsync(container, query, userId, clock, cancellationToken);
    }

    public async Task<int> CountByUserAsync(string userId, CancellationToken cancellationToken)
    {
        // Recipes only (no docType), as the list. An aggregate in one partition: one small result.
        var query = new QueryDefinition("SELECT VALUE COUNT(1) FROM c WHERE c.userId = @userId AND NOT IS_DEFINED(c.docType)")
            .WithParameter("@userId", userId);
        var options = new QueryRequestOptions { PartitionKey = new PartitionKey(userId) };
        var count = 0;
        using var iterator = container.GetItemQueryIterator<int>(query, requestOptions: options);
        while (iterator.HasMoreResults)
        {
            count += (await iterator.ReadNextAsync(cancellationToken)).Sum();
        }

        return count;
    }

    public Task<bool> HoldsMoreThanAsync(string userId, long bytes, IReadOnlySet<string> exceptIds, CancellationToken cancellationToken) =>
        _sizeChecks.RunAsync(userId, () => AddUpAsync(userId, bytes, exceptIds, cancellationToken), cancellationToken);

    private async Task<bool> AddUpAsync(string userId, long bytes, IReadOnlySet<string> exceptIds, CancellationToken cancellationToken)
    {
        // The same documents as the list, one page in memory at a time and in no set order, and no
        // further than the answer needs. Not a SUM in the database: it would need a stored size on
        // every document and an index on it.
        var query = new QueryDefinition("SELECT * FROM c WHERE c.userId = @userId AND NOT IS_DEFINED(c.docType)")
            .WithParameter("@userId", userId);
        long held = 0;
        await foreach (var stored in CosmosVersionedQuery.StreamAsync(container, query, userId, StoredDocument<Recipe>.Read, clock, cancellationToken))
        {
            held += exceptIds.Contains(stored.Value.Id) ? 0 : RecipeStorageLimit.SizeOf(stored.Value) + stored.UnknownBytes;
            if (held > bytes)
            {
                return true;
            }
        }

        return false;
    }

    public async Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken)
    {
        var stored = await ReadStoredAsync(userId, id, cancellationToken);
        return stored is { } found
            ? new VersionedRecipe(found.Recipe.Value, found.ETag) { UnknownBytes = found.Recipe.UnknownBytes }
            : null;
    }

    private async Task<(StoredDocument<Recipe> Recipe, string ETag)?> ReadStoredAsync(string userId, string id, CancellationToken cancellationToken)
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
        var recipe = await JsonSerializer.DeserializeAsync<StoredDocument<Recipe>>(response.Content, RecipeJson.Options, cancellationToken)
            ?? throw new InvalidDataException("Cosmos DB returned an empty recipe document.");
        var etag = response.Headers.ETag
            ?? throw new InvalidDataException("Cosmos DB returned a recipe without an ETag.");
        return (recipe, etag);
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
        // Read again for the fields this version does not know, which the caller cannot pass on. The
        // ETag ties them to the version that was edited, and If-Match to the one that is replaced.
        if (await ReadStoredAsync(recipe.UserId, recipe.Id, cancellationToken) is not { } stored)
        {
            return ReplaceOutcome.NotFound;
        }

        if (!string.Equals(stored.ETag, version, StringComparison.Ordinal))
        {
            return ReplaceOutcome.Conflict;
        }

        var json = JsonSerializer.SerializeToUtf8Bytes(stored.Recipe.WithValue(recipe), RecipeJson.Options);
        RecipeBatchLimit.EnsureRecipeFits(json.Length);
        using var body = new MemoryStream(json);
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

    public async Task<IReadOnlyList<VersionedRecipe>> AddRangeAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken)
    {
        if (recipes.Count == 0)
        {
            return [];
        }

        // One transactional batch per partition (the user): Cosmos commits every create or none.
        // A batch holds at most 100 operations and 2 MB; an import is capped at 100 recipes, and
        // its size is measured before it is sent (RecipeBatchLimit) because the 1 MiB request
        // body cap alone does not keep it under 2 MB.
        var batch = container.CreateTransactionalBatch(new PartitionKey(userId));
        foreach (var recipe in recipes)
        {
            if (recipe.UserId != userId)
            {
                throw new ArgumentException("Every recipe in the batch must belong to the given user.", nameof(recipes));
            }

            batch.CreateItem(recipe);
        }

        RecipeBatchLimit.EnsureFits(recipes);
        using var response = await batch.ExecuteAsync(cancellationToken);
        // Keeps the status, so a throttled or unavailable import is a 429 or 503, not a 500.
        ThrowIfBatchFailed(response, $"an import of {recipes.Count} new recipes");

        return WithBatchETags(recipes, response);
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

        RecipeBatchLimit.EnsureFits(recipes);
        using var response = await batch.ExecuteAsync(cancellationToken);
        if (response.StatusCode == HttpStatusCode.Conflict)
        {
            return null;
        }

        ThrowIfBatchFailed(response, $"a keyed save of {recipes.Count} new recipes");
        return WithBatchETags(recipes, response);
    }

    public async Task<IReadOnlyList<VersionedRecipe>> GetManyAsync(string userId, IReadOnlyList<string> ids, CancellationToken cancellationToken)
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
        var found = new Dictionary<string, VersionedRecipe>(StringComparer.Ordinal);
        foreach (var recipe in await CosmosVersionedQuery.RunAsync(container, query, userId, clock, cancellationToken))
        {
            found[recipe.Recipe.Id] = recipe;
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

    public Task<bool> SeedSamplesOnceAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken) =>
        _samples.SeedSamplesOnceAsync(userId, samples, cancellationToken);

    public Task<IReadOnlyList<VersionedRecipe>> RestoreSamplesAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken) =>
        _samples.RestoreSamplesAsync(userId, samples, cancellationToken);

    /// <summary>The recipes of a successful batch of creates, each with the ETag its operation returned.</summary>
    private static List<VersionedRecipe> WithBatchETags(IReadOnlyList<Recipe> recipes, TransactionalBatchResponse response) =>
        recipes
            .Select((recipe, index) => new VersionedRecipe(
                recipe,
                response[index].ETag ?? throw new InvalidDataException("Cosmos DB saved a recipe without returning an ETag.")))
            .ToList();

    /// <summary>
    /// Status and activity id only (see <see cref="CosmosBatchException"/>), and the status is kept,
    /// so a throttled (429) or unavailable (503) batch is reported as such rather than as a 500.
    /// </summary>
    private static void ThrowIfBatchFailed(TransactionalBatchResponse response, string what) =>
        CosmosBatchException.ThrowIfFailed(response, what);
}
