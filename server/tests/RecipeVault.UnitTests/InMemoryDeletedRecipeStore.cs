using System.Security.Cryptography;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;

namespace RecipeVault.Tests;

/// <summary>
/// Deleted recipes in memory, for tests, held to <see cref="DeletedRecipeStoreContract"/> like the real
/// stores. Shared by the unit and API suites (linked into the API test project). It moves and restores
/// through the recipe and picture stores it is given, so a failure set on those is met here too. Like the
/// local store it leaves the picture of a moved recipe to the caller's clean-up. <see cref="Before"/> and
/// <see cref="After"/> run around every call with its name, to fail it, to lose its answer or to run another
/// request at exactly that point; <see cref="After"/> once the store has done its part.
/// </summary>
public sealed class InMemoryDeletedRecipeStore(IRecipeRepository recipes, IRecipePhotoStore photos) : IDeletedRecipeStore
{
    public const string Move = "move";
    public const string List = "list";
    public const string Find = "find";
    public const string Restore = "restore";
    public const string Remove = "remove";
    public const string RemoveAll = "remove all";

    private const int MaxMoveAttempts = 3;

    /// <summary>One write at a time, as the real stores' single step: no other write sees one half done.</summary>
    private readonly SemaphoreSlim _writing = new(1, 1);
    private readonly Lock _gate = new();
    private readonly List<Stored> _all = [];
    private readonly List<string> _calls = [];

    public Func<string, Task>? Before { get; set; }

    public Func<string, Task>? After { get; set; }

    /// <summary>The ids of what is kept for restoring, whoever's it is, oldest first. No markers.</summary>
    public IReadOnlyList<string> KeptIds => Read(all => all.Where(s => s.Recipe is not null).Select(s => s.Header.Id).ToList());

    /// <summary>How many documents there are, markers too, whoever's they are.</summary>
    public int Count => Read(all => all.Count);

    /// <summary>How often the call with this name was made.</summary>
    public int CallsOf(string name)
    {
        lock (_gate)
        {
            return _calls.Count(c => c == name);
        }
    }

    /// <summary>Puts a deleted recipe there as it would be after a delete at <paramref name="deletedAt"/>, and gives its id.</summary>
    public string Add(Recipe recipe, DateTimeOffset deletedAt, long? bytes = null)
    {
        var stored = NewEntry(recipe, photo: null, deletedAt);
        if (bytes is { } size)
        {
            stored = stored with { Header = stored.Header with { Bytes = size } };
        }

        Write(all => all.Add(stored));
        return stored.Header.Id;
    }

    public Task<MoveOutcome> MoveAsync(
        string userId, string recipeId, string? version, DateTimeOffset now, CancellationToken cancellationToken) =>
        CallAsync(Move, () => MoveOnceAsync(userId, recipeId, version, now, cancellationToken), cancellationToken);

    public Task<IReadOnlyList<DeletedRecipe>> ListAsync(string userId, CancellationToken cancellationToken) =>
        CallAsync(
            List,
            () => Task.FromResult<IReadOnlyList<DeletedRecipe>>(Read(all => all
                .Where(s => s.UserId == userId && s.Recipe is not null)
                .Select(s => s.Header)
                .Reverse()
                .OrderByDescending(h => h.DeletedAt, StringComparer.Ordinal)
                .ToList())),
            cancellationToken);

    public Task<DeletedRecipeFound?> FindAsync(string userId, string deletedId, CancellationToken cancellationToken) =>
        CallAsync(
            Find,
            () => Task.FromResult(Read(all => all.Find(s => IsFor(s, userId, deletedId))) switch
            {
                null => null,
                { Recipe: { } recipe } kept => new DeletedRecipeFound(
                    kept.Header, new DeletedRecipeContent(recipe, kept.Photo is not null), RestoredAs: null, kept.Version),
                { } marker => new DeletedRecipeFound(Entry: null, Content: null, marker.RestoredAs, marker.Version),
            }),
            cancellationToken);

    public Task<RestoreOutcome> TryRestoreAsync(
        string userId, string deletedId, DeletedRecipeFound found, string asId, CancellationToken cancellationToken) =>
        CallAsync(
            Restore,
            async () =>
            {
                await _writing.WaitAsync(cancellationToken);
                try
                {
                    return await RestoreOnceAsync(userId, deletedId, found, asId, cancellationToken);
                }
                finally
                {
                    _writing.Release();
                }
            },
            cancellationToken);

    public Task RemoveAsync(string userId, string deletedId, CancellationToken cancellationToken) =>
        RemoveWhereAsync(Remove, s => IsFor(s, userId, deletedId) && s.Recipe is not null, cancellationToken);

    public Task RemoveAllAsync(string userId, CancellationToken cancellationToken) =>
        RemoveWhereAsync(RemoveAll, s => s.UserId == userId, cancellationToken);

    private async Task<MoveOutcome> MoveOnceAsync(
        string userId, string recipeId, string? version, DateTimeOffset now, CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < MaxMoveAttempts; attempt++)
        {
            if (await recipes.GetForUpdateAsync(userId, recipeId, cancellationToken) is not { } current)
            {
                return new MoveOutcome(MoveStatus.NotFound);
            }

            if (version is not null && current.Version != version)
            {
                return new MoveOutcome(MoveStatus.Conflict);
            }

            if (RecipeBatchLimit.SerializedBytes([current.Recipe]) > RecipeBatchLimit.MaxBatchBytes)
            {
                throw new DeletedRecipeTooLargeException();
            }

            var photo = current.Recipe.Photo is null ? null : await photos.GetAsync(userId, recipeId, cancellationToken);
            var entry = NewEntry(current.Recipe, photo, now);
            await _writing.WaitAsync(cancellationToken);
            DeleteStatus deleted;
            try
            {
                deleted = await recipes.DeleteIfMatchAsync(userId, recipeId, current.Version, cancellationToken);
                if (deleted == DeleteStatus.Deleted)
                {
                    Write(all => all.Add(entry));
                }
            }
            finally
            {
                _writing.Release();
            }

            if (deleted == DeleteStatus.Deleted)
            {
                return new MoveOutcome(MoveStatus.Moved, entry.Header.Id);
            }

            if (deleted == DeleteStatus.NotFound)
            {
                return new MoveOutcome(MoveStatus.NotFound);
            }

            if (version is not null)
            {
                return new MoveOutcome(MoveStatus.Conflict);
            }
        }

        throw new RecipeStoreException(
            RecipeStoreFailureKind.Unavailable,
            retryAfter: null,
            activityId: null,
            new InvalidOperationException("Other requests kept changing the recipe."));
    }

    private async Task<RestoreOutcome> RestoreOnceAsync(
        string userId, string deletedId, DeletedRecipeFound found, string asId, CancellationToken cancellationToken)
    {
        var kept = Read(all => all.Find(s => IsFor(s, userId, deletedId)));
        if (kept?.Recipe is null || kept.Version != found.Version)
        {
            return new RestoreOutcome(RestoreStatus.Changed);
        }

        var photo = kept.Photo is { } copy ? Parsed(copy) : null;
        if (await recipes.AddRangeIfAbsentAsync(userId, [kept.Recipe with { Id = asId }], cancellationToken) is not [var added])
        {
            return new RestoreOutcome(RestoreStatus.IdTaken);
        }

        if (photo is not null)
        {
            try
            {
                var saved = await photos.TrySaveAsync(added.Recipe, added.Version, photo, cancellationToken);
                if (saved.Status != ReplaceStatus.Replaced)
                {
                    throw new InvalidOperationException($"The picture was not saved with its recipe: {saved.Status}.");
                }

                added = new VersionedRecipe(saved.Recipe!, saved.Version!);
            }
            catch
            {
                // All or nothing, like a Cosmos transactional batch.
                await recipes.DeleteAsync(userId, asId, CancellationToken.None);
                throw;
            }
        }

        var marker = new Stored(
            userId, kept.Header, Recipe: null, Photo: null, new RestoredRecipe(asId, asId != kept.Header.RecipeId), NewVersion());
        Write(all => all[all.IndexOf(kept)] = marker);
        return new RestoreOutcome(RestoreStatus.Restored, added);
    }

    private Task RemoveWhereAsync(string name, Predicate<Stored> which, CancellationToken cancellationToken) =>
        CallAsync(
            name,
            async () =>
            {
                await _writing.WaitAsync(cancellationToken);
                try
                {
                    Write(all => all.RemoveAll(which));
                    return true;
                }
                finally
                {
                    _writing.Release();
                }
            },
            cancellationToken);

    private static Stored NewEntry(Recipe recipe, StoredRecipePhoto? photo, DateTimeOffset deletedAt)
    {
        var id = DeletedRecipe.IdPrefix + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        var bytes = RecipeBatchLimit.SerializedBytes([recipe]) + (photo?.Jpeg.Length ?? 0);
        var header = new DeletedRecipe(id, recipe.Id, recipe.Title, IsoTimestamp.Format(deletedAt), bytes);
        return new Stored(recipe.UserId, header, recipe, photo, RestoredAs: null, NewVersion());
    }

    private static string NewVersion() => $"\"{Guid.NewGuid():N}\"";

    private static bool IsFor(Stored stored, string userId, string deletedId) =>
        stored.UserId == userId && stored.Header.Id == deletedId;

    private static JpegPhoto Parsed(StoredRecipePhoto copy) =>
        JpegPhoto.TryParse(copy.Jpeg.Span, out var photo, out var error) ? photo : throw new InvalidOperationException(error);

    private T Read<T>(Func<List<Stored>, T> read)
    {
        lock (_gate)
        {
            return read(_all);
        }
    }

    private void Write(Action<List<Stored>> write)
    {
        lock (_gate)
        {
            write(_all);
        }
    }

    private async Task<T> CallAsync<T>(string name, Func<Task<T>> call, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            _calls.Add(name);
        }

        if (Before is { } before)
        {
            await before(name);
        }

        // Like the real stores: a call for a request that was abandoned does nothing.
        cancellationToken.ThrowIfCancellationRequested();
        var result = await call();
        if (After is { } after)
        {
            await after(name);
        }

        return result;
    }

    /// <summary>What is kept, with <paramref name="Recipe"/>; or a marker, with <paramref name="RestoredAs"/>.</summary>
    private sealed record Stored(
        string UserId, DeletedRecipe Header, Recipe? Recipe, StoredRecipePhoto? Photo, RestoredRecipe? RestoredAs, string Version);
}
