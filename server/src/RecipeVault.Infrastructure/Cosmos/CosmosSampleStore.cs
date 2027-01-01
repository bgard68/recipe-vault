using System.Net;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The sample recipes in Cosmos DB: the once-per-account seeding (with its one retry after a 408)
/// and the restore. Both write the user's "samples added" marker (<see cref="SamplesMarker"/>) in
/// the same transactional batch as the samples. Moved out of <see cref="CosmosRecipeRepository"/>,
/// which delegates to it, so the repository keeps to recipe reads and writes. The seeding and its
/// 408 retry moved as they were; the restore now also checks the batch size
/// (<see cref="RecipeBatchLimit"/>) and returns each restored recipe's version.
/// </summary>
internal sealed class CosmosSampleStore(Container container, TimeProvider clock)
{
    /// <summary>A transactional batch holds at most 100 operations; seeding adds one for the marker.</summary>
    private const int MaxBatchOperations = 100;

    /// <summary>One try at a first 408, then the 408 goes to the caller (see SeedSamplesOnceAsync).</summary>
    private const int SeedAttempts = 2;

    public Task<bool> SeedSamplesOnceAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken)
    {
        RequireSampleBatch(userId, samples);
        return SeedSamplesOnceAsync(userId, _ => Task.FromResult(samples), cancellationToken);
    }

    /// <summary>Asks for the samples only once the marker is known to be missing.</summary>
    public async Task<bool> SeedSamplesOnceAsync(
        string userId, Func<CancellationToken, Task<IReadOnlyList<Recipe>>> loadSamples, CancellationToken cancellationToken)
    {
        var partition = new PartitionKey(userId);

        for (var attempt = 1; ; attempt++)
        {
            try
            {
                return await SeedAttemptAsync(userId, loadSamples, partition, cancellationToken);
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

    /// <summary>
    /// Upserts the samples and the marker in one batch; returns the samples with the ETags the
    /// batch gave them (the marker is the batch's first operation, so sample i is result i + 1).
    /// </summary>
    public async Task<IReadOnlyList<VersionedRecipe>> RestoreSamplesAsync(
        string userId,
        IReadOnlyList<Recipe> samples,
        CancellationToken cancellationToken)
    {
        RequireSampleBatch(userId, samples);
        RecipeBatchLimit.EnsureFits(samples);
        var batch = container.CreateTransactionalBatch(new PartitionKey(userId))
            .UpsertItem(SamplesMarker.For(userId, IsoTimestamp.Format(clock.GetUtcNow())));
        foreach (var sample in samples)
        {
            batch.UpsertItem(sample);
        }

        using var response = await batch.ExecuteAsync(cancellationToken);
        CosmosBatchException.ThrowIfFailed(response, $"the restore of {samples.Count} sample recipes");
        return samples
            .Select((sample, index) => new VersionedRecipe(
                sample,
                response[index + 1].ETag ?? throw new InvalidDataException("Cosmos DB restored a sample without returning an ETag.")))
            .ToList();
    }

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
    private async Task<bool> SeedAttemptAsync(
        string userId,
        Func<CancellationToken, Task<IReadOnlyList<Recipe>>> loadSamples,
        PartitionKey partition,
        CancellationToken cancellationToken)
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

        var samples = await loadSamples(cancellationToken);
        RequireSampleBatch(userId, samples);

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

        CosmosBatchException.ThrowIfFailed(response, $"the samples for a new account ({samples.Count} recipes)");
        return true;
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
}
