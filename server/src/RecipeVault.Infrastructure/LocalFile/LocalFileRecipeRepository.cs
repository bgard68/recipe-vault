using RecipeVault.Application;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// Recipes in one JSON file, for local development without Cosmos DB. The first run (no file yet)
/// seeds the sample recipes for <see cref="LocalDevUser"/>. A file that exists but cannot be read
/// or parsed is an error, never re-seeded: seeding then would overwrite the developer's data.
/// Calls are serialized with a lock because each one is a whole-file read-modify-write; that also
/// makes an import (one write) atomic and a versioned replace a true compare-and-swap.
/// </summary>
public sealed class LocalFileRecipeRepository(string filePath) : IRecipeRepository, IDisposable
{
    private readonly SemaphoreSlim _lock = new(1, 1);
    private readonly RecipeFile _file = new(filePath);

    public string Backend => StorageBackends.LocalFile;

    public string FilePath => _file.FilePath;

    public Task<IReadOnlyList<Recipe>> ListByUserAsync(string userId, CancellationToken cancellationToken) =>
        LockedAsync<IReadOnlyList<Recipe>>(async ct =>
        {
            var all = await ReadAllAsync(ct);
            return all.Where(r => r.UserId == userId)
                .OrderByDescending(r => r.UpdatedAt, StringComparer.Ordinal)
                .ToList();
        }, cancellationToken);

    public Task<Recipe?> GetByIdAsync(string userId, string id, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            return all.FirstOrDefault(r => r.UserId == userId && r.Id == id);
        }, cancellationToken);

    public Task<Recipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var index = all.FindIndex(r => r.UserId == recipe.UserId && r.Id == recipe.Id);
            if (index >= 0)
            {
                all[index] = recipe;
            }
            else
            {
                all.Insert(0, recipe);
            }

            await WriteAllAsync(all, ct);
            return recipe;
        }, cancellationToken);

    public Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var recipe = all.FirstOrDefault(r => r.UserId == userId && r.Id == id);
            return recipe is null ? null : new VersionedRecipe(recipe, RecipeContentVersion.Of(recipe));
        }, cancellationToken);

    public Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var index = all.FindIndex(r => r.UserId == recipe.UserId && r.Id == recipe.Id);
            if (index < 0)
            {
                return ReplaceOutcome.NotFound;
            }

            if (RecipeContentVersion.Of(all[index]) != version)
            {
                return ReplaceOutcome.Conflict;
            }

            all[index] = recipe;
            await WriteAllAsync(all, ct);
            return ReplaceOutcome.Replaced(recipe);
        }, cancellationToken);

    public Task<IReadOnlyList<Recipe>> AddRangeAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken)
    {
        if (recipes.Any(r => r.UserId != userId))
        {
            throw new ArgumentException("Every recipe in the batch must belong to the given user.", nameof(recipes));
        }

        return LockedAsync<IReadOnlyList<Recipe>>(async ct =>
        {
            var all = await ReadAllAsync(ct);
            if (recipes.Any(r => all.Exists(e => e.UserId == userId && e.Id == r.Id)))
            {
                // Like a Cosmos create conflict: the whole batch is refused and nothing is written.
                throw new InvalidOperationException("A recipe in the batch already exists; nothing was saved.");
            }

            all.InsertRange(0, recipes);
            await WriteAllAsync(all, ct);
            return recipes;
        }, cancellationToken);
    }

    public Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var removed = all.RemoveAll(r => r.UserId == userId && r.Id == id);
            if (removed == 0)
            {
                return false;
            }

            await WriteAllAsync(all, ct);
            return true;
        }, cancellationToken);

    public void Dispose() => _lock.Dispose();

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

    private Task<List<Recipe>> ReadAllAsync(CancellationToken cancellationToken) => _file.ReadAllAsync(cancellationToken);

    private Task WriteAllAsync(List<Recipe> recipes, CancellationToken cancellationToken) =>
        _file.WriteAllAsync(recipes, cancellationToken);
}
