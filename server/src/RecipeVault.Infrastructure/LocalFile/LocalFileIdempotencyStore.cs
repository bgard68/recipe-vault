using System.Text.Json;
using RecipeVault.Application.Idempotency;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// Idempotency-Key records for the local store, in a sidecar JSON file next to the recipe file
/// (<c>&lt;store&gt;.idempotency.json</c>), so the recipe file stays a plain array of recipes. Each
/// call is a whole-file read-modify-write under one lock, which makes every conditional write a
/// true compare-and-swap. Each write also drops records older than
/// <see cref="IdempotencyRecord.Retention"/>, as Cosmos DB's ttl does. A file that cannot be
/// parsed is an error, never reset: resetting would forget keys still in use.
/// </summary>
public sealed class LocalFileIdempotencyStore(string recipeFilePath, TimeProvider clock) : IIdempotencyStore, IIdempotencyEraser, IDisposable
{
    private readonly SemaphoreSlim _lock = new(1, 1);

    public string FilePath { get; } = recipeFilePath + ".idempotency.json";

    public Task<string?> TryCreateAsync(IdempotencyRecord record, CancellationToken cancellationToken) =>
        LockedAsync<string?>(async ct =>
        {
            var entries = await ReadAsync(ct);
            if (entries.Exists(e => e.Matches(record.UserId, record.Id)))
            {
                return null;
            }

            var entry = Entry.Of(record);
            entries.Add(entry);
            await WriteAsync(entries, ct);
            return entry.Version;
        }, cancellationToken);

    public Task<VersionedIdempotencyRecord?> GetAsync(string userId, string id, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var entries = await ReadAsync(ct);
            var entry = entries.Find(e => e.Matches(userId, id));
            return entry is null ? null : new VersionedIdempotencyRecord(entry.Record, entry.Version);
        }, cancellationToken);

    public Task<string?> TryReplaceAsync(IdempotencyRecord record, string version, CancellationToken cancellationToken) =>
        LockedAsync<string?>(async ct =>
        {
            var entries = await ReadAsync(ct);
            var index = entries.FindIndex(e => e.Matches(record.UserId, record.Id));
            if (index < 0 || entries[index].Version != version)
            {
                return null;
            }

            entries[index] = Entry.Of(record);
            await WriteAsync(entries, ct);
            return entries[index].Version;
        }, cancellationToken);

    public Task ReleaseAsync(string userId, string id, string version, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var entries = await ReadAsync(ct);
            if (entries.RemoveAll(e => e.Matches(userId, id) && e.Version == version) > 0)
            {
                await WriteAsync(entries, ct);
            }

            return true;
        }, cancellationToken);

    /// <summary>Every key record of the user, in one write under the lock.</summary>
    public Task<int> DeleteAllRecordsAsync(string userId, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var entries = await ReadAsync(ct);
            var removed = entries.RemoveAll(e => string.Equals(e.Record.UserId, userId, StringComparison.Ordinal));
            if (removed > 0)
            {
                await WriteAsync(entries, ct);
            }

            return removed;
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
                    $"The local idempotency file '{FilePath}' does not hold a JSON array. Fix or delete the file.");
        }
    }

    private Task WriteAsync(List<Entry> entries, CancellationToken cancellationToken)
    {
        var now = clock.GetUtcNow();
        var live = entries.Where(e => !e.Record.IsExpiredAt(now)).ToList();
        return JsonFile.WriteAtomicAsync(FilePath, live, RecipeJson.Indented, cancellationToken);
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

    /// <summary>A record and its version: a new random one on every write, like an ETag.</summary>
    internal sealed record Entry(IdempotencyRecord Record, string Version)
    {
        public static Entry Of(IdempotencyRecord record) => new(record, Guid.NewGuid().ToString("N"));

        public bool Matches(string userId, string id) =>
            string.Equals(Record.UserId, userId, StringComparison.Ordinal) && string.Equals(Record.Id, id, StringComparison.Ordinal);
    }
}
