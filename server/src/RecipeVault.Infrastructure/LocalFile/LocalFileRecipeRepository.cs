using RecipeVault.Application;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// Recipes in one JSON file, for local development without Cosmos DB. The first run (no file yet)
/// seeds the sample recipes for <see cref="LocalDevUser"/>. A file that exists but cannot be read
/// or parsed is an error, never re-seeded: seeding then would overwrite the developer's data.
/// Calls are serialized with a lock because each one is a whole-file read-modify-write; that also
/// makes an import (one write) atomic and a versioned replace a true compare-and-swap. Which users
/// have had the samples added is kept in a sidecar file (<see cref="SamplesMarkerFile"/>), read
/// and written inside the same lock.
/// </summary>
public sealed class LocalFileRecipeRepository(string filePath) : IRecipeRepository, IRecipeEraser, IDisposable
{
    private readonly SemaphoreSlim _lock = new(1, 1);
    private readonly RecipeFile _file = new(filePath);
    private readonly SamplesMarkerFile _markers = new(filePath);

    public string Backend => StorageBackends.LocalFile;

    public string FilePath => _file.FilePath;

    public Task<IReadOnlyList<VersionedRecipe>> ListVersionedByUserAsync(string userId, CancellationToken cancellationToken) =>
        LockedAsync<IReadOnlyList<VersionedRecipe>>(async ct =>
        {
            var all = await ReadAllAsync(ct);
            return all.Where(r => r.Value.UserId == userId)
                .OrderByDescending(r => r.Value.UpdatedAt, StringComparer.Ordinal)
                .Select(Versioned)
                .ToList();
        }, cancellationToken);

    public Task<int> CountByUserAsync(string userId, CancellationToken cancellationToken) =>
        LockedAsync(async ct => (await ReadAllAsync(ct)).Count(r => r.Value.UserId == userId), cancellationToken);

    public Task<VersionedRecipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var index = IndexOf(all, recipe.UserId, recipe.Id);
            var saved = new StoredDocument<Recipe>(recipe);
            if (index >= 0)
            {
                all[index] = saved;
            }
            else
            {
                all.Insert(0, saved);
            }

            await WriteAllAsync(all, ct);
            return Versioned(saved);
        }, cancellationToken);

    public Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var index = IndexOf(all, userId, id);
            return index < 0 ? null : Versioned(all[index]);
        }, cancellationToken);

    public Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var index = IndexOf(all, recipe.UserId, recipe.Id);
            if (index < 0)
            {
                return ReplaceOutcome.NotFound;
            }

            if (RecipeContentVersion.Of(all[index]) != version)
            {
                return ReplaceOutcome.Conflict;
            }

            // The same size limit as the Cosmos store, so both accept the same edits.
            var replacement = all[index].WithValue(recipe);
            RecipeBatchLimit.EnsureRecipeFits(RecipeBatchLimit.SerializedBytes([recipe]) + replacement.UnknownBytes);
            all[index] = replacement;
            await WriteAllAsync(all, ct);
            return ReplaceOutcome.Replaced(recipe, RecipeContentVersion.Of(replacement));
        }, cancellationToken);

    public Task<IReadOnlyList<VersionedRecipe>> AddRangeAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken)
    {
        RequireOwner(userId, recipes);

        // The same size limit as the Cosmos batch, so both stores accept the same imports.
        RecipeBatchLimit.EnsureFits(recipes);
        return LockedAsync<IReadOnlyList<VersionedRecipe>>(async ct =>
        {
            var all = await ReadAllAsync(ct);
            if (recipes.Any(r => IndexOf(all, userId, r.Id) >= 0))
            {
                // Like a Cosmos create conflict: the whole batch is refused and nothing is written.
                throw new InvalidOperationException("A recipe in the batch already exists; nothing was saved.");
            }

            var added = AsNew(recipes);
            all.InsertRange(0, added);
            await WriteAllAsync(all, ct);
            return added.Select(Versioned).ToList();
        }, cancellationToken);
    }

    public Task<IReadOnlyList<VersionedRecipe>?> AddRangeIfAbsentAsync(
        string userId,
        IReadOnlyList<Recipe> recipes,
        CancellationToken cancellationToken)
    {
        RequireOwner(userId, recipes);
        RecipeBatchLimit.EnsureFits(recipes);
        return LockedAsync<IReadOnlyList<VersionedRecipe>?>(async ct =>
        {
            var all = await ReadAllAsync(ct);

            // Like the Cosmos batch's create conflict: one taken id and nothing is written.
            if (recipes.Any(r => IndexOf(all, userId, r.Id) >= 0))
            {
                return null;
            }

            var added = AsNew(recipes);
            if (added.Count > 0)
            {
                all.InsertRange(0, added);
                await WriteAllAsync(all, ct);
            }

            return added.Select(Versioned).ToList();
        }, cancellationToken);
    }

    public Task<IReadOnlyList<VersionedRecipe>> GetManyAsync(string userId, IReadOnlyList<string> ids, CancellationToken cancellationToken) =>
        LockedAsync<IReadOnlyList<VersionedRecipe>>(async ct =>
        {
            var all = await ReadAllAsync(ct);
            return ids.Distinct(StringComparer.Ordinal)
                .Select(id => IndexOf(all, userId, id))
                .Where(index => index >= 0)
                .Select(index => Versioned(all[index]))
                .ToList();
        }, cancellationToken);

    public async Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken) =>
        await DeleteCoreAsync(userId, id, version: null, cancellationToken) == DeleteStatus.Deleted;

    public Task<DeleteStatus> DeleteIfMatchAsync(string userId, string id, string version, CancellationToken cancellationToken) =>
        DeleteCoreAsync(userId, id, version, cancellationToken);

    /// <summary>A delete, conditional on the content version when <paramref name="version"/> is given.</summary>
    private Task<DeleteStatus> DeleteCoreAsync(string userId, string id, string? version, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var index = IndexOf(all, userId, id);
            if (index < 0)
            {
                return DeleteStatus.NotFound;
            }

            if (version is not null && RecipeContentVersion.Of(all[index]) != version)
            {
                return DeleteStatus.Conflict;
            }

            // Every match, as before: a hand-edited file could hold the same id twice.
            all.RemoveAll(r => r.Value.UserId == userId && r.Value.Id == id);
            await WriteAllAsync(all, ct);
            return DeleteStatus.Deleted;
        }, cancellationToken);

    public Task<bool> SeedSamplesOnceAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken)
    {
        RequireOwner(userId, samples);
        return SeedSamplesOnceAsync(userId, _ => Task.FromResult(samples), cancellationToken);
    }

    public Task<bool> SeedSamplesOnceAsync(
        string userId, Func<CancellationToken, Task<IReadOnlyList<Recipe>>> loadSamples, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var markers = await _markers.ReadAsync(ct);
            if (markers.Contains(userId))
            {
                return false;
            }

            var samples = await loadSamples(ct);
            RequireOwner(userId, samples);

            // Only samples the user does not have: a store seeded by the old first-run logic, or a
            // sample the user already edited, keeps its recipe as it is.
            var all = await ReadAllAsync(ct);
            var missing = samples.Where(s => IndexOf(all, userId, s.Id) < 0).ToList();
            if (missing.Count > 0)
            {
                all.InsertRange(0, AsNew(missing));
                await WriteAllAsync(all, ct);
            }

            // Recipes first, then the marker: a crash in between leaves no marker, and the retry
            // adds only what is still missing, so nothing is duplicated or lost.
            markers.Add(userId);
            await _markers.WriteAsync(markers, ct);
            return true;
        }, cancellationToken);

    /// <remarks>
    /// Two files cannot change in one step, so this writes the recipes first and the marker
    /// second, inside the lock. A crash in between leaves the restored recipes without a marker,
    /// and the next list then adds only samples that are still missing -- none -- and records it.
    /// </remarks>
    public Task<IReadOnlyList<VersionedRecipe>> RestoreSamplesAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken)
    {
        RequireOwner(userId, samples);
        RecipeBatchLimit.EnsureFits(samples);
        return LockedAsync<IReadOnlyList<VersionedRecipe>>(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var restored = AsNew(samples);
            foreach (var sample in restored)
            {
                var index = IndexOf(all, userId, sample.Value.Id);
                if (index >= 0)
                {
                    all[index] = sample;
                }
                else
                {
                    all.Insert(0, sample);
                }
            }

            if (samples.Count > 0)
            {
                await WriteAllAsync(all, ct);
            }

            var markers = await _markers.ReadAsync(ct);
            if (markers.Add(userId))
            {
                await _markers.WriteAsync(markers, ct);
            }

            return restored.Select(Versioned).ToList();
        }, cancellationToken);
    }

    /// <summary>
    /// Every recipe of the user, in one write under the lock (so here it is all or nothing). The
    /// samples marker is in its own file and stays.
    /// </summary>
    public Task<int> DeleteAllRecipesAsync(string userId, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var removed = all.RemoveAll(r => r.Value.UserId == userId);
            if (removed > 0)
            {
                await WriteAllAsync(all, ct);
            }

            return removed;
        }, cancellationToken);

    public void Dispose() => _lock.Dispose();

    private static VersionedRecipe Versioned(StoredDocument<Recipe> recipe) =>
        new(recipe.Value, RecipeContentVersion.Of(recipe)) { UnknownBytes = recipe.UnknownBytes };

    private static int IndexOf(List<StoredDocument<Recipe>> all, string userId, string id) =>
        all.FindIndex(r => r.Value.UserId == userId && r.Value.Id == id);

    private static List<StoredDocument<Recipe>> AsNew(IEnumerable<Recipe> recipes) =>
        recipes.Select(r => new StoredDocument<Recipe>(r)).ToList();

    private static void RequireOwner(string userId, IReadOnlyList<Recipe> recipes)
    {
        if (recipes.Any(r => r.UserId != userId))
        {
            throw new ArgumentException("Every recipe in the batch must belong to the given user.", nameof(recipes));
        }
    }

    private async Task<T> LockedAsync<T>(Func<CancellationToken, Task<T>> action, CancellationToken cancellationToken)
    {
        await _lock.WaitAsync(cancellationToken);
        try
        {
            return await action(cancellationToken);
        }
        finally
        {
            _lock.Release();
        }
    }

    private Task<List<StoredDocument<Recipe>>> ReadAllAsync(CancellationToken cancellationToken) => _file.ReadAllAsync(cancellationToken);

    private Task WriteAllAsync(List<StoredDocument<Recipe>> recipes, CancellationToken cancellationToken) =>
        _file.WriteAllAsync(recipes, cancellationToken);
}
