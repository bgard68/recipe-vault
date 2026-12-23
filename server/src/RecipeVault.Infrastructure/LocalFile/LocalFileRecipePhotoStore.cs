using System.Text.Json;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// The users' own pictures for the local store, in a sidecar JSON file next to the recipe file
/// (<c>&lt;store&gt;.photos.json</c>), so the recipe file stays small and readable. Each call is a
/// whole-file read-modify-write under one lock. A file that cannot be parsed is an error, never reset.
/// <para>
/// Two files cannot change in one step, unlike Cosmos DB's batch. The recipe is replaced first, through
/// <paramref name="recipes"/>, because that is what can be refused. A crash before the picture is
/// written leaves a recipe that names a picture it does not have, which reads as none; saving or
/// removing the picture again puts it right.
/// </para>
/// </summary>
public sealed class LocalFileRecipePhotoStore(string recipeFilePath, IRecipeRepository recipes) : IRecipePhotoStore, IDisposable
{
    private readonly SemaphoreSlim _lock = new(1, 1);

    public string FilePath { get; } = recipeFilePath + ".photos.json";

    public Task<StoredRecipePhoto?> GetAsync(string userId, string recipeId, CancellationToken cancellationToken) =>
        LockedAsync(
            async () => (await LoadAsync(cancellationToken)).Find(p => IsFor(p, userId, recipeId))?.Value is { } found
                ? new StoredRecipePhoto(found.Hash, found.Data, found.Version)
                : null,
            cancellationToken);

    public Task<IReadOnlyList<RecipePhotoEntry>> ListAsync(string userId, CancellationToken cancellationToken) =>
        LockedAsync<IReadOnlyList<RecipePhotoEntry>>(
            async () => (await LoadAsync(cancellationToken))
                .Select(p => p.Value)
                .Where(p => p.UserId == userId)
                .Select(p => new RecipePhotoEntry(p.RecipeId, p.Hash, p.Version))
                .ToList(),
            cancellationToken);

    public async Task<int> CountAsync(string userId, CancellationToken cancellationToken) =>
        (await ListAsync(userId, cancellationToken)).Count;

    public Task<ReplaceOutcome> TrySaveAsync(Recipe recipe, string version, JpegPhoto photo, CancellationToken cancellationToken) =>
        ReplaceAsync(
            recipe,
            version,
            new Entry(recipe.UserId, recipe.Id, photo.Hash, Guid.NewGuid().ToString("N"), photo.Bytes.ToArray()),
            cancellationToken);

    public Task<ReplaceOutcome> TryRemoveAsync(Recipe recipe, string version, CancellationToken cancellationToken) =>
        ReplaceAsync(recipe, version, null, cancellationToken);

    public Task DeleteAsync(string userId, string recipeId, string version, CancellationToken cancellationToken) =>
        LockedAsync(
            async () =>
            {
                var all = await LoadAsync(cancellationToken);
                if (all.RemoveAll(p => IsFor(p, userId, recipeId) && p.Value.Version == version) > 0)
                {
                    await WriteAsync(all, cancellationToken);
                }

                return true;
            },
            cancellationToken);

    public void Dispose() => _lock.Dispose();

    /// <summary>The recipe, then <paramref name="photo"/> in the place of its picture, or none for null.</summary>
    private Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, Entry? photo, CancellationToken cancellationToken) =>
        LockedAsync(
            async () =>
            {
                // Read first: a file that cannot be read must stop this before the recipe changes.
                var all = await LoadAsync(cancellationToken);
                var outcome = await recipes.ReplaceAsync(recipe, version, cancellationToken);
                if (outcome.Status != ReplaceStatus.Replaced)
                {
                    return outcome;
                }

                all.RemoveAll(p => IsFor(p, recipe.UserId, recipe.Id));
                if (photo is not null)
                {
                    all.Add(new(photo));
                }

                // Not cancelled any more: the recipe already says so.
                await WriteAsync(all, CancellationToken.None);
                return outcome;
            },
            cancellationToken);

    private static bool IsFor(StoredDocument<Entry> photo, string userId, string recipeId) =>
        photo.Value.UserId == userId && photo.Value.RecipeId == recipeId;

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
                    $"The local photos file '{FilePath}' does not hold a JSON array. Fix or delete the file.");
        }
    }

    private Task WriteAsync(List<StoredDocument<Entry>> photos, CancellationToken cancellationToken) =>
        JsonFile.WriteAtomicAsync(FilePath, photos, RecipeJson.Indented, cancellationToken);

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

    /// <summary>A picture and its version: a new random one on every save, like an ETag.</summary>
    internal sealed record Entry(string UserId, string RecipeId, string Hash, string Version, byte[] Data) : IStoredBlank
    {
        /// <summary>The hash matches no recipe's, so a picture without its fields is never shown.</summary>
        public static object Blank => new Entry(UserId: "", RecipeId: "", Hash: "", Version: "", Data: []);
    }
}
