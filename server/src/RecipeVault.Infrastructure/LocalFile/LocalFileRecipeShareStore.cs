using System.Text.Json;
using System.Text.Json.Serialization;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// Shares for the local store, in a sidecar JSON file next to the recipe file
/// (<c>&lt;store&gt;.shares.json</c>). Each call is a whole-file read-modify-write under one lock,
/// which makes every conditional write a true compare-and-swap. A pending lookup past its time is
/// treated as gone, as Cosmos DB's ttl does. A file that cannot be parsed is an error, never reset.
/// As every write rewrites the whole file, each row keeps the fields only a newer version of the app
/// knows (<see cref="StoredDocument{T}"/>); a new link's record starts afresh, as in Cosmos DB.
/// </summary>
public sealed class LocalFileRecipeShareStore(string recipeFilePath, TimeProvider clock) : IRecipeShareStore, IDisposable
{
    private readonly SemaphoreSlim _lock = new(1, 1);

    public string FilePath { get; } = recipeFilePath + ".shares.json";

    public Task<VersionedRecipeShare?> GetAsync(string userId, string recipeId, CancellationToken cancellationToken) =>
        ReadAsync(content => content.Shares.Find(s => IsFor(s, userId, recipeId))?.Value, cancellationToken);

    public Task<bool> TrySaveAsync(RecipeShare share, string? version, CancellationToken cancellationToken) =>
        ChangeAsync(
            content =>
            {
                var index = content.Shares.FindIndex(s => IsFor(s, share.UserId, share.RecipeId));
                if ((index < 0 ? null : content.Shares[index].Value.Version) != version)
                {
                    return false;
                }

                if (index >= 0)
                {
                    content.Shares.RemoveAt(index);
                }

                content.Shares.Add(new(new VersionedRecipeShare(share, Guid.NewGuid().ToString("N"))));
                return true;
            },
            cancellationToken);

    public async Task<bool> TryDeleteAsync(string userId, string recipeId, string version, CancellationToken cancellationToken)
    {
        var changed = false;
        await ChangeAsync(
            content =>
            {
                changed = content.Shares.Exists(s => IsFor(s, userId, recipeId) && s.Value.Version != version);
                return !changed && content.Shares.RemoveAll(s => IsFor(s, userId, recipeId)) > 0;
            },
            cancellationToken);
        return !changed;
    }

    public Task<IReadOnlyList<string>> ListRecipeIdsAsync(string userId, CancellationToken cancellationToken) =>
        ReadAsync<IReadOnlyList<string>>(
            content => content.Shares.Select(s => s.Value.Share).Where(s => s.UserId == userId).Select(s => s.RecipeId).ToList(),
            cancellationToken);

    public Task AddPendingLookupAsync(ShareLookup lookup, CancellationToken cancellationToken) =>
        ChangeAsync(
            content =>
            {
                content.Lookups.Add(new(new Entry(
                    lookup.TokenHash, lookup.UserId, lookup.RecipeId, clock.GetUtcNow() + IRecipeShareStore.PendingLifetime)));
                return true;
            },
            cancellationToken);

    public Task<bool> ConfirmLookupAsync(ShareLookup lookup, CancellationToken cancellationToken) =>
        ChangeAsync(
            content =>
            {
                var index = content.Lookups.FindIndex(l => l.Value.TokenHash == lookup.TokenHash);
                if (index < 0)
                {
                    return false;
                }

                var pending = content.Lookups[index];
                content.Lookups[index] = pending.WithValue(pending.Value with { ExpiresAt = null });
                return true;
            },
            cancellationToken);

    public Task<ShareLookup?> GetLookupAsync(string tokenHash, CancellationToken cancellationToken) =>
        ReadAsync(
            content => content.Lookups.Find(l => l.Value.TokenHash == tokenHash)?.Value is { } found
                ? new ShareLookup(found.TokenHash, found.UserId, found.RecipeId)
                : null,
            cancellationToken);

    public Task DeleteLookupAsync(string tokenHash, CancellationToken cancellationToken) =>
        ChangeAsync(content => content.Lookups.RemoveAll(l => l.Value.TokenHash == tokenHash) > 0, cancellationToken);

    public void Dispose() => _lock.Dispose();

    private static bool IsFor(StoredDocument<VersionedRecipeShare> entry, string userId, string recipeId) =>
        entry.Value.Share.UserId == userId && entry.Value.Share.RecipeId == recipeId;

    private Task<T> ReadAsync<T>(Func<Content, T> read, CancellationToken cancellationToken) =>
        LockedAsync(async () => read(await LoadAsync(cancellationToken)), cancellationToken);

    /// <summary>Runs <paramref name="change"/> and saves the file when it answers true.</summary>
    private Task<bool> ChangeAsync(Func<Content, bool> change, CancellationToken cancellationToken) =>
        LockedAsync(
            async () =>
            {
                var content = await LoadAsync(cancellationToken);
                if (!change(content))
                {
                    return false;
                }

                await JsonFile.WriteAtomicAsync(FilePath, content, RecipeJson.Indented, cancellationToken);
                return true;
            },
            cancellationToken);

    private async Task<Content> LoadAsync(CancellationToken cancellationToken)
    {
        var stream = JsonFile.OpenIfExists(FilePath);
        if (stream is null)
        {
            return new Content([], []);
        }

        await using (stream)
        {
            // JsonException for corrupt content propagates unchanged and the file is left as is.
            var content = await JsonSerializer.DeserializeAsync<Content>(stream, RecipeJson.Options, cancellationToken);
            if (content is not { Shares: not null, Lookups: not null })
            {
                throw new InvalidDataException(
                    $"The local shares file '{FilePath}' does not hold shares and lookups. Fix or delete the file.");
            }

            var now = clock.GetUtcNow();
            content.Lookups.RemoveAll(l => l.Value.ExpiresAt <= now);
            return content;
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

    internal sealed record Content(List<StoredDocument<VersionedRecipeShare>> Shares, List<StoredDocument<Entry>> Lookups)
    {
        /// <summary>What a newer version stored beside the shares and lookups.</summary>
        [JsonExtensionData]
        public Dictionary<string, JsonElement>? Unknown { get; init; }
    }

    /// <summary>A lookup; <see cref="ExpiresAt"/> only while it is pending.</summary>
    internal sealed record Entry(string TokenHash, string UserId, string RecipeId, DateTimeOffset? ExpiresAt) : IStoredBlank
    {
        /// <summary>Matches no link, no user and no recipe, so a lookup without its field opens nothing.</summary>
        public static object Blank => new Entry(TokenHash: "", UserId: "", RecipeId: "", ExpiresAt: null);
    }
}
