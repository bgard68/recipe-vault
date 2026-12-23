using System.Text.Json;
using System.Text.Json.Serialization;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// The per-user documents (meal plan, shopping list) for the local store, in a sidecar JSON file
/// next to the recipe file (<c>&lt;store&gt;.documents.json</c>), so the recipe file stays a plain
/// array of recipes and no recipe operation can see one. Each call is a whole-file
/// read-modify-write under one lock, which makes every conditional write a true compare-and-swap.
/// A file that cannot be parsed is an error, never reset: resetting would lose every document.
/// Fields only a newer version of the app knows are kept (<see cref="StoredDocument{T}"/>).
/// </summary>
public sealed class LocalFileUserDocumentStore(string recipeFilePath) : IUserDocumentStore, IDisposable
{
    private readonly SemaphoreSlim _lock = new(1, 1);

    public string FilePath { get; } = recipeFilePath + ".documents.json";

    public Task<VersionedUserDocument<T>?> GetAsync<T>(string userId, string kind, CancellationToken cancellationToken)
        where T : class =>
        LockedAsync<VersionedUserDocument<T>?>(async ct =>
        {
            var entry = (await ReadAsync(ct)).Find(e => e.Matches(userId, kind));
            return entry is null ? null : new VersionedUserDocument<T>(StoredDocument<T>.Read(entry.Content).Value, entry.Version);
        }, cancellationToken);

    public Task<string?> TryCreateAsync<T>(string userId, string kind, T document, CancellationToken cancellationToken)
        where T : class =>
        LockedAsync<string?>(async ct =>
        {
            var entries = await ReadAsync(ct);
            if (entries.Exists(e => e.Matches(userId, kind)))
            {
                return null;
            }

            var entry = new Entry(userId, kind, Entry.NewVersion(), JsonSerializer.SerializeToElement(document, RecipeJson.Options));
            entries.Add(entry);
            await WriteAsync(entries, ct);
            return entry.Version;
        }, cancellationToken);

    public Task<string?> TryReplaceAsync<T>(string userId, string kind, T document, string version, CancellationToken cancellationToken)
        where T : class =>
        LockedAsync<string?>(async ct =>
        {
            var entries = await ReadAsync(ct);
            var index = entries.FindIndex(e => e.Matches(userId, kind));
            if (index < 0 || !string.Equals(entries[index].Version, version, StringComparison.Ordinal))
            {
                return null;
            }

            var content = StoredDocument<T>.Read(entries[index].Content).WithValue(document);
            entries[index] = entries[index] with
            {
                Version = Entry.NewVersion(),
                Content = JsonSerializer.SerializeToElement(content, RecipeJson.Options),
            };
            await WriteAsync(entries, ct);
            return entries[index].Version;
        }, cancellationToken);

    public Task DeleteAsync(string userId, string kind, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var entries = await ReadAsync(ct);
            if (entries.RemoveAll(e => e.Matches(userId, kind)) > 0)
            {
                await WriteAsync(entries, ct);
            }

            return true;
        }, cancellationToken);

    public void Dispose() => _lock.Dispose();

    private async Task<List<Entry>> ReadAsync(CancellationToken cancellationToken)
    {
        var stream = JsonFile.OpenIfExists(FilePath);
        if (stream is null)
        {
            return [];
        }

        await using (stream)
        {
            // JsonException for corrupt content propagates unchanged and the file is left as is.
            return await JsonSerializer.DeserializeAsync<List<Entry>>(stream, RecipeJson.Options, cancellationToken)
                ?? throw new InvalidDataException(
                    $"The local documents file '{FilePath}' does not hold a JSON array. Fix or delete the file.");
        }
    }

    private Task WriteAsync(List<Entry> entries, CancellationToken cancellationToken) =>
        JsonFile.WriteAtomicAsync(FilePath, entries, RecipeJson.Indented, cancellationToken);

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

    /// <summary>
    /// A document and its version: a new random one on every write, like an ETag, and quoted, so it
    /// is a strong HTTP entity tag as it stands.
    /// </summary>
    internal sealed record Entry(string UserId, string Kind, string Version, JsonElement Content)
    {
        /// <summary>What a newer version stored beside the content.</summary>
        [JsonExtensionData]
        public Dictionary<string, JsonElement>? Unknown { get; init; }

        public static string NewVersion() => $"\"{Guid.NewGuid():N}\"";

        public bool Matches(string userId, string kind) =>
            string.Equals(UserId, userId, StringComparison.Ordinal) && string.Equals(Kind, kind, StringComparison.Ordinal);
    }
}
