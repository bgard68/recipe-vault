using System.Text.Json;
using RecipeVault.Application.Publishing;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// The publications for the local store, with their pictures, in a sidecar JSON file next to the recipe
/// file (<c>&lt;store&gt;.public.json</c>). Each call is a whole-file read-modify-write under one lock, so
/// a publication and its picture change together. A file that cannot be parsed is an error, never reset.
/// </summary>
public sealed class LocalFilePublicationStore(string recipeFilePath) : IPublicationStore, IDisposable
{
    private readonly SemaphoreSlim _lock = new(1, 1);

    public string FilePath { get; } = recipeFilePath + ".public.json";

    public Task<IReadOnlyList<VersionedPublication>> ListAsync(CancellationToken cancellationToken) =>
        LockedAsync<IReadOnlyList<VersionedPublication>>(
            async () => (await LoadAsync(cancellationToken)).Select(e => e.Value.ToPublication()).ToList(), cancellationToken);

    public Task<VersionedPublication?> GetAsync(string ownerId, string recipeId, CancellationToken cancellationToken) =>
        LockedAsync(
            async () => Find(await LoadAsync(cancellationToken), ownerId, recipeId)?.Value.ToPublication(), cancellationToken);

    public Task<bool> TrySaveAsync(
        Publication publication, VersionedPublication? replaces, PublicPhoto? photo, CancellationToken cancellationToken)
    {
        if (publication.Content.Photo != photo?.Hash)
        {
            throw new ArgumentException("A publication is saved with the picture it names.", nameof(photo));
        }

        return LockedAsync(
            async () =>
            {
                var all = await LoadAsync(cancellationToken);
                var stored = Find(all, publication.OwnerId, publication.RecipeId);
                if (stored?.Value.Version != replaces?.Version)
                {
                    return false;
                }

                if (stored is not null)
                {
                    all.Remove(stored);
                }

                all.Add(new(Entry.From(publication, photo)));
                await WriteAsync(all, cancellationToken);
                return true;
            },
            cancellationToken);
    }

    public Task<bool> TryDeleteAsync(VersionedPublication stored, CancellationToken cancellationToken) =>
        LockedAsync(
            async () =>
            {
                var all = await LoadAsync(cancellationToken);
                if (Find(all, stored.Publication.OwnerId, stored.Publication.RecipeId) is not { } found)
                {
                    return true;
                }

                if (found.Value.Version != stored.Version)
                {
                    return false;
                }

                all.Remove(found);
                await WriteAsync(all, cancellationToken);
                return true;
            },
            cancellationToken);

    public Task<PublicPhoto?> GetPhotoAsync(string ownerId, string recipeId, CancellationToken cancellationToken) =>
        LockedAsync(
            async () => Find(await LoadAsync(cancellationToken), ownerId, recipeId)?.Value is { Content.Photo: { } hash, PhotoData: { } data }
                ? new PublicPhoto(hash, data)
                : null,
            cancellationToken);

    public void Dispose() => _lock.Dispose();

    private static StoredDocument<Entry>? Find(List<StoredDocument<Entry>> all, string ownerId, string recipeId) =>
        all.Find(e => e.Value.OwnerId == ownerId && e.Value.RecipeId == recipeId);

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
                    $"The local publications file '{FilePath}' does not hold a JSON array. Fix or delete the file.");
        }
    }

    private Task WriteAsync(List<StoredDocument<Entry>> publications, CancellationToken cancellationToken) =>
        JsonFile.WriteAtomicAsync(FilePath, publications, RecipeJson.Indented, cancellationToken);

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

    /// <summary>A publication, its picture and its version: a new random one on every save, like an ETag.</summary>
    internal sealed record Entry(
        string OwnerId,
        string RecipeId,
        string PublicId,
        bool InDemo,
        bool ForNewAccounts,
        bool IncludesNotes,
        string PublishedAt,
        PublicRecipeContent Content,
        byte[]? PhotoData,
        bool? AppPhoto,
        string Version) : IStoredBlank
    {
        private static readonly PublicRecipeContent BlankContent = (PublicRecipeContent)StoredDefaults.Of(typeof(PublicRecipeContent))!;

        /// <summary>Belongs to nobody, so one without its owner is never shown.</summary>
        public static object Blank => new Entry(
            OwnerId: "", RecipeId: "", PublicId: "", InDemo: false, ForNewAccounts: false, IncludesNotes: false,
            PublishedAt: "", BlankContent, PhotoData: null, AppPhoto: null, Version: "");

        public static Entry From(Publication publication, PublicPhoto? photo) => new(
            publication.OwnerId,
            publication.RecipeId,
            publication.PublicId,
            publication.InDemo,
            publication.ForNewAccounts,
            publication.IncludesNotes,
            publication.PublishedAt,
            publication.Content,
            photo?.Jpeg.ToArray(),
            publication.AppPhoto ? true : null,
            Guid.NewGuid().ToString("N"));

        public VersionedPublication ToPublication() => new(
            new Publication(OwnerId, RecipeId, PublicId, InDemo, ForNewAccounts, IncludesNotes, PublishedAt, Content) { AppPhoto = AppPhoto == true },
            Version);
    }
}
