using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Tests;

/// <summary>
/// The users' own pictures in memory, for tests, beside <paramref name="recipes"/> and held to
/// <see cref="RecipePhotoStoreContract"/> like the real stores. Shared by the unit and API suites
/// (linked into the API test project). <see cref="Before"/> runs ahead of every call with its number
/// (from 1), to fail it or to run another request at exactly that point.
/// </summary>
public sealed class InMemoryRecipePhotoStore(IRecipeRepository recipes) : IRecipePhotoStore
{
    private readonly Lock _gate = new();
    private readonly Dictionary<(string UserId, string RecipeId), StoredRecipePhoto> _photos = [];
    private int _calls;

    public Func<int, Task>? Before { get; set; }

    /// <summary>How many store calls were made.</summary>
    public int Calls => _calls;

    /// <summary>Whose pictures there are, in order.</summary>
    public IReadOnlyList<(string UserId, string RecipeId)> Keys
    {
        get
        {
            lock (_gate)
            {
                return _photos.Keys.Order().ToList();
            }
        }
    }

    /// <summary>Puts a picture there without its recipe, as a failure between the two deletes would leave it.</summary>
    public void Add(string userId, string recipeId, string hash, byte[] jpeg)
    {
        lock (_gate)
        {
            _photos[(userId, recipeId)] = new StoredRecipePhoto(hash, jpeg, Guid.NewGuid().ToString("N"));
        }
    }

    public Task<StoredRecipePhoto?> GetAsync(string userId, string recipeId, CancellationToken cancellationToken) =>
        CallAsync(() => _photos.GetValueOrDefault((userId, recipeId)), cancellationToken);

    public Task<IReadOnlyList<RecipePhotoEntry>> ListAsync(string userId, CancellationToken cancellationToken) =>
        CallAsync<IReadOnlyList<RecipePhotoEntry>>(
            () => _photos.Where(p => p.Key.UserId == userId)
                .Select(p => new RecipePhotoEntry(p.Key.RecipeId, p.Value.Hash, p.Value.Version))
                .ToList(),
            cancellationToken);

    public Task<int> CountAsync(string userId, CancellationToken cancellationToken) =>
        CallAsync(() => _photos.Keys.Count(k => k.UserId == userId), cancellationToken);

    public async Task<ReplaceOutcome> TrySaveAsync(Recipe recipe, string version, JpegPhoto photo, CancellationToken cancellationToken)
    {
        await CallAsync(() => 0, cancellationToken);
        var outcome = await recipes.ReplaceAsync(recipe, version, cancellationToken);
        if (outcome.Status == ReplaceStatus.Replaced)
        {
            Add(recipe.UserId, recipe.Id, photo.Hash, photo.Bytes.ToArray());
        }

        return outcome;
    }

    public async Task<ReplaceOutcome> TryRemoveAsync(Recipe recipe, string version, CancellationToken cancellationToken)
    {
        await CallAsync(() => 0, cancellationToken);
        var outcome = await recipes.ReplaceAsync(recipe, version, cancellationToken);
        lock (_gate)
        {
            if (outcome.Status == ReplaceStatus.Replaced)
            {
                _photos.Remove((recipe.UserId, recipe.Id));
            }
        }

        return outcome;
    }

    public Task DeleteAsync(string userId, string recipeId, string version, CancellationToken cancellationToken) =>
        CallAsync(
            () => _photos.GetValueOrDefault((userId, recipeId))?.Version == version && _photos.Remove((userId, recipeId)),
            cancellationToken);

    private async Task<T> CallAsync<T>(Func<T> call, CancellationToken cancellationToken)
    {
        var number = Interlocked.Increment(ref _calls);
        if (Before is { } before)
        {
            await before(number);
        }

        // Like the real stores: a call for a request that was abandoned does nothing.
        cancellationToken.ThrowIfCancellationRequested();
        lock (_gate)
        {
            return call();
        }
    }
}
