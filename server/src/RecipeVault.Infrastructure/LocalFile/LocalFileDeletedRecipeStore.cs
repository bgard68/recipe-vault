using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// Deleted recipes for the local store, in a sidecar JSON file next to the recipe file
/// (<c>&lt;store&gt;.deleted.json</c>). One entry holds the recipe and its picture. Each call is a
/// whole-file read-modify-write under one lock. A file that cannot be parsed is an error, never reset.
/// <para>
/// Several files cannot change in one step, unlike Cosmos DB's batch, so the order makes sure that a stop
/// in between never loses a recipe. A delete writes the entry first: after a stop there is the recipe and
/// an entry. A restore first writes down the id it is about to use, then adds the recipe, then its picture,
/// and only then drops the entry's content: the next <see cref="FindAsync"/> finishes what was begun.
/// </para>
/// <para>
/// Fields of a recipe that this version does not know are lost here, because
/// <see cref="IRecipeRepository"/> does not hand them out. Cosmos DB's store keeps them.
/// </para>
/// </summary>
public sealed class LocalFileDeletedRecipeStore(
    string recipeFilePath, IRecipeRepository recipes, IRecipePhotoStore photos, TimeProvider clock) : IDeletedRecipeStore, IDisposable
{
    private const int MaxAttempts = 3;

    /// <summary>How long a marker is the answer to the same restore again, as in Cosmos DB.</summary>
    private static readonly TimeSpan MarkerLifetime = TimeSpan.FromHours(24);

    private readonly SemaphoreSlim _lock = new(1, 1);

    public string FilePath { get; } = recipeFilePath + ".deleted.json";

    public Task<MoveOutcome> MoveAsync(
        string userId, string recipeId, string? version, DateTimeOffset now, CancellationToken cancellationToken) =>
        LockedAsync(
            async () =>
            {
                // Read first: a file that cannot be read must stop this before the recipe is deleted.
                var all = await LoadAsync(cancellationToken);
                for (var attempt = 0; attempt < MaxAttempts; attempt++)
                {
                    if (await recipes.GetForUpdateAsync(userId, recipeId, cancellationToken) is not { } stored)
                    {
                        return new MoveOutcome(MoveStatus.NotFound);
                    }

                    if (version is not null && stored.Version != version)
                    {
                        return new MoveOutcome(MoveStatus.Conflict);
                    }

                    var photo = stored.Recipe.Photo is null ? null : await photos.GetAsync(userId, recipeId, cancellationToken);
                    var entry = NewEntry(stored.Recipe, photo, now);

                    // Markers have no ttl here, so each delete drops the old ones.
                    all.RemoveAll(e => IsOldMarker(e.Value));
                    all.Add(new(entry));
                    await WriteAsync(all, cancellationToken);

                    // Not cancelled any more: a stop here would leave the recipe and an entry.
                    var deleted = await recipes.DeleteIfMatchAsync(userId, recipeId, stored.Version, CancellationToken.None);
                    if (deleted == DeleteStatus.Deleted)
                    {
                        if (photo is not null)
                        {
                            await photos.DeleteAsync(userId, recipeId, photo.Version, CancellationToken.None);
                        }

                        return new MoveOutcome(MoveStatus.Moved, entry.Id);
                    }

                    all.RemoveAll(e => e.Value.Id == entry.Id);
                    await WriteAsync(all, CancellationToken.None);
                    if (deleted == DeleteStatus.NotFound)
                    {
                        return new MoveOutcome(MoveStatus.NotFound);
                    }
                }

                // Only without a version: with one, the changed recipe was the answer above.
                throw new RecipeStoreException(
                    RecipeStoreFailureKind.Unavailable,
                    retryAfter: null,
                    activityId: null,
                    new InvalidOperationException($"The recipe changed during each of {MaxAttempts} attempts to delete it."));
            },
            cancellationToken);

    public Task<IReadOnlyList<DeletedRecipe>> ListAsync(string userId, CancellationToken cancellationToken) =>
        LockedAsync<IReadOnlyList<DeletedRecipe>>(
            async () => (await LoadAsync(cancellationToken))
                .Select(e => e.Value)
                .Where(e => e.UserId == userId && e.Recipe is not null)
                .Select(HeaderOf)
                .OrderByDescending(h => h.DeletedAt, StringComparer.Ordinal)
                .ThenBy(h => h.Id, StringComparer.Ordinal)
                .ToList(),
            cancellationToken);

    public Task<DeletedRecipeFound?> FindAsync(string userId, string deletedId, CancellationToken cancellationToken) =>
        LockedAsync(
            async () =>
            {
                var all = await LoadAsync(cancellationToken);
                if (Find(all, userId, deletedId) is not { } entry)
                {
                    return null;
                }

                if (entry is { Recipe: { } kept, RestoredAs: { } begun }
                    && await recipes.GetForUpdateAsync(userId, begun, cancellationToken) is { } there
                    && there.Recipe.CreatedAt == kept.CreatedAt)
                {
                    // A restore stopped after it had added the recipe. Its creation date tells it from
                    // another recipe that has taken that id meanwhile.
                    entry = await FinishRestoreAsync(all, entry, begun);
                }

                return entry.Recipe is { } recipe
                    ? new DeletedRecipeFound(HeaderOf(entry), new DeletedRecipeContent(recipe, entry.Photo is not null), null, entry.Version)
                    : new DeletedRecipeFound(null, null, new RestoredRecipe(entry.RestoredAs ?? "", entry.RestoredAs != entry.RecipeId), entry.Version);
            },
            cancellationToken);

    public Task<RestoreOutcome> TryRestoreAsync(
        string userId, string deletedId, DeletedRecipeFound found, string asId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(found);
        return LockedAsync(
            async () =>
            {
                var all = await LoadAsync(cancellationToken);
                if (Find(all, userId, deletedId) is not { Recipe: { } recipe } entry || entry.Version != found.Version)
                {
                    return new RestoreOutcome(RestoreStatus.Changed);
                }

                // Before anything is written: a picture that cannot be read back must stop the restore.
                _ = PictureOf(entry);
                if (await recipes.GetForUpdateAsync(userId, asId, cancellationToken) is not null)
                {
                    return new RestoreOutcome(RestoreStatus.IdTaken);
                }

                // The version stays: nobody else has done anything with the entry yet.
                entry = Put(all, entry with { RestoredAs = asId });
                await WriteAsync(all, cancellationToken);

                // Not cancelled any more: the next FindAsync would have to finish it.
                var added = await recipes.AddRangeIfAbsentAsync(userId, [recipe with { Id = asId }], CancellationToken.None);
                if (added is null)
                {
                    Put(all, entry with { RestoredAs = null });
                    await WriteAsync(all, CancellationToken.None);
                    return new RestoreOutcome(RestoreStatus.IdTaken);
                }

                await FinishRestoreAsync(all, entry, asId);
                return new RestoreOutcome(RestoreStatus.Restored, added[0]);
            },
            cancellationToken);
    }

    /// <summary>A marker stays: it is the answer to a restore whose first answer was lost, and holds no content.</summary>
    public Task RemoveAsync(string userId, string deletedId, CancellationToken cancellationToken) =>
        RemoveWhereAsync(e => e.UserId == userId && e.Id == deletedId && e.Recipe is not null, cancellationToken);

    public Task RemoveAllAsync(string userId, CancellationToken cancellationToken) =>
        RemoveWhereAsync(e => e.UserId == userId, cancellationToken);

    public void Dispose() => _lock.Dispose();

    /// <summary>Random, unlike in Cosmos DB: here the same recipe deleted twice can have the same version.</summary>
    private static Entry NewEntry(Recipe recipe, StoredRecipePhoto? photo, DateTimeOffset now)
    {
        var bytes = RecipeBatchLimit.SerializedBytes([recipe]);
        if (bytes > RecipeBatchLimit.MaxBatchBytes)
        {
            // It could not be added again either.
            throw new DeletedRecipeTooLargeException();
        }

        return new Entry(
            DeletedRecipe.IdPrefix + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32)),
            recipe.UserId,
            recipe.Id,
            recipe.Title,
            IsoTimestamp.Format(now),
            bytes + (photo?.Jpeg.Length ?? 0),
            NewVersion(),
            recipe,
            photo?.Jpeg.ToArray(),
            RestoredAs: null,
            RestoredAt: null);
    }

    private static string NewVersion() => Guid.NewGuid().ToString("N");

    private static DeletedRecipe HeaderOf(Entry entry) => new(entry.Id, entry.RecipeId, entry.Title, entry.DeletedAt, entry.Bytes);

    private static Entry? Find(List<StoredDocument<Entry>> all, string userId, string deletedId) =>
        all.Find(e => e.Value.UserId == userId && e.Value.Id == deletedId)?.Value;

    /// <summary>The entry in the place of the one with its id.</summary>
    private static Entry Put(List<StoredDocument<Entry>> all, Entry entry)
    {
        var index = all.FindIndex(e => e.Value.UserId == entry.UserId && e.Value.Id == entry.Id);
        all[index] = all[index].WithValue(entry);
        return entry;
    }

    private static JpegPhoto? PictureOf(Entry entry) =>
        entry.Photo is null ? null
        : JpegPhoto.TryParse(entry.Photo, out var photo, out var error) ? photo
        : throw new InvalidDataException($"The picture of a deleted recipe cannot be read: {error}");

    private bool IsOldMarker(Entry entry) =>
        entry is { Recipe: null, RestoredAt: { } at }
        && (!DateTimeOffset.TryParse(at, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var restored)
            || clock.GetUtcNow() - restored > MarkerLifetime);

    /// <summary>
    /// The picture, when the recipe still names it and has none, and then the marker in the entry's place.
    /// A recipe that was changed or deleted again since it was added is left as it is.
    /// </summary>
    private async Task<Entry> FinishRestoreAsync(List<StoredDocument<Entry>> all, Entry entry, string asId)
    {
        if (PictureOf(entry) is { } photo)
        {
            var saved = false;
            for (var attempt = 0; attempt < MaxAttempts && !saved; attempt++)
            {
                saved = await recipes.GetForUpdateAsync(entry.UserId, asId, CancellationToken.None) is not { } current
                    || current.Recipe.Photo != photo.Hash
                    || (await photos.GetAsync(entry.UserId, asId, CancellationToken.None))?.Hash == photo.Hash
                    || (await photos.TrySaveAsync(current.Recipe, current.Version, photo, CancellationToken.None)).Status == ReplaceStatus.Replaced;
            }

            if (!saved)
            {
                // The entry keeps the picture, and the next attempt to restore finishes this.
                throw new RecipeStoreException(
                    RecipeStoreFailureKind.Unavailable,
                    retryAfter: null,
                    activityId: null,
                    new InvalidOperationException($"The recipe changed during each of {MaxAttempts} attempts to restore its picture."));
            }
        }

        var marker = Put(all, entry with
        {
            Title = "",
            Bytes = 0,
            Version = NewVersion(),
            Recipe = null,
            Photo = null,
            RestoredAs = asId,
            RestoredAt = IsoTimestamp.Format(clock.GetUtcNow()),
        });
        await WriteAsync(all, CancellationToken.None);
        return marker;
    }

    private Task RemoveWhereAsync(Predicate<Entry> matches, CancellationToken cancellationToken) =>
        LockedAsync(
            async () =>
            {
                var all = await LoadAsync(cancellationToken);
                if (all.RemoveAll(e => matches(e.Value)) > 0)
                {
                    await WriteAsync(all, cancellationToken);
                }

                return true;
            },
            cancellationToken);

    private async Task<List<StoredDocument<Entry>>> LoadAsync(CancellationToken cancellationToken)
    {
        var stream = JsonFile.OpenIfExists(FilePath);
        if (stream is null)
        {
            return [];
        }

        await using (stream)
        {
            // JsonException for corrupt content propagates unchanged and the file is left as is.
            return await JsonSerializer.DeserializeAsync<List<StoredDocument<Entry>>>(stream, RecipeJson.Options, cancellationToken)
                ?? throw new InvalidDataException(
                    $"The local deleted recipes file '{FilePath}' does not hold a JSON array. Fix or delete the file.");
        }
    }

    private Task WriteAsync(List<StoredDocument<Entry>> entries, CancellationToken cancellationToken) =>
        JsonFile.WriteAtomicAsync(FilePath, entries, RecipeJson.Indented, cancellationToken);

    private async Task<T> LockedAsync<T>(Func<Task<T>> action, CancellationToken cancellationToken)
    {
        await _lock.WaitAsync(cancellationToken);
        try
        {
            return await action();
        }
        finally
        {
            _lock.Release();
        }
    }

    /// <summary>
    /// A deleted recipe, or after a restore its marker: then <see cref="Recipe"/> is null. While a restore
    /// runs, and after one that stopped, both <see cref="Recipe"/> and <see cref="RestoredAs"/> are set.
    /// </summary>
    internal sealed record Entry(
        string Id,
        string UserId,
        string RecipeId,
        string Title,
        string DeletedAt,
        long Bytes,
        string Version,
        Recipe? Recipe,
        byte[]? Photo,
        string? RestoredAs,
        string? RestoredAt) : IStoredBlank
    {
        public static object Blank => new Entry(
            Id: "",
            UserId: "",
            RecipeId: "",
            Title: "Untitled recipe",
            DeletedAt: "1970-01-01T00:00:00.000Z",
            Bytes: 0,
            Version: "",
            Recipe: null,
            Photo: null,
            RestoredAs: null,
            RestoredAt: null);
    }
}
