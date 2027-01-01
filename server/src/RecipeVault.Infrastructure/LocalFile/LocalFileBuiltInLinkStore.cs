using System.Text.Json;
using RecipeVault.Application.Publishing;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// The links for the local store, in a sidecar JSON file next to the recipe file
/// (<c>&lt;store&gt;.builtins.json</c>): one object, and no file while there are none. Each call is a
/// whole-file read-modify-write under one lock. A file that cannot be parsed is an error, never reset.
/// </summary>
public sealed class LocalFileBuiltInLinkStore(string recipeFilePath) : IBuiltInLinkStore, IDisposable
{
    private readonly SemaphoreSlim _lock = new(1, 1);

    public string FilePath { get; } = recipeFilePath + ".builtins.json";

    public Task<VersionedBuiltInLinks?> GetAsync(CancellationToken cancellationToken) =>
        LockedAsync(async () => (await LoadAsync(cancellationToken))?.Value.ToLinks(), cancellationToken);

    public Task<bool> TrySaveAsync(BuiltInLinks links, VersionedBuiltInLinks? replaces, CancellationToken cancellationToken) =>
        LockedAsync(
            async () =>
            {
                var stored = await LoadAsync(cancellationToken);
                if (stored?.Value.Version != replaces?.Version)
                {
                    return false;
                }

                // The same owner's keeps the fields this version does not know; nothing of somebody else's stays.
                var document = stored is not null && stored.Value.OwnerId == links.OwnerId
                    ? stored.WithValue(Entry.From(links, stored.Value.Links))
                    : new StoredDocument<Entry>(Entry.From(links, before: null));
                await JsonFile.WriteAtomicAsync(FilePath, document, RecipeJson.Indented, cancellationToken);
                return true;
            },
            cancellationToken);

    public Task<bool> TryDeleteAsync(VersionedBuiltInLinks stored, CancellationToken cancellationToken) =>
        LockedAsync(
            async () =>
            {
                if (await LoadAsync(cancellationToken) is not { } found)
                {
                    return true;
                }

                if (found.Value.Version != stored.Version)
                {
                    return false;
                }

                File.Delete(FilePath);
                return true;
            },
            cancellationToken);

    public void Dispose() => _lock.Dispose();

    private async Task<StoredDocument<Entry>?> LoadAsync(CancellationToken cancellationToken)
    {
        var stream = JsonFile.OpenIfExists(FilePath);
        if (stream is null)
        {
            return null;
        }

        await using (stream)
        {
            // JsonException for corrupt content propagates unchanged and the file is left as is.
            return await JsonSerializer.DeserializeAsync<StoredDocument<Entry>>(stream, RecipeJson.Options, cancellationToken)
                ?? throw new InvalidDataException(
                    $"The local file of links '{FilePath}' does not hold a JSON object. Fix or delete the file.");
        }
    }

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

    /// <summary>The links and their version: a new random one on every save, like an ETag.</summary>
    internal sealed record Entry(
        string OwnerId, IReadOnlyDictionary<string, StoredDocument<StoredBuiltInLink>?> Links, string Version) : IStoredBlank
    {
        /// <summary>Belongs to nobody, so one without its owner counts as empty.</summary>
        public static object Blank => new Entry(OwnerId: "", new Dictionary<string, StoredDocument<StoredBuiltInLink>?>(), Version: "");

        public static Entry From(BuiltInLinks links, IReadOnlyDictionary<string, StoredDocument<StoredBuiltInLink>?>? before) =>
            new(links.OwnerId, StoredBuiltInLink.From(links, before), Guid.NewGuid().ToString("N"));

        public VersionedBuiltInLinks ToLinks() => new(new BuiltInLinks(OwnerId, StoredBuiltInLink.Read(Links)), Version);
    }
}
