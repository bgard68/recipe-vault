using RecipeVault.Application.Idempotency;

namespace RecipeVault.Tests;

/// <summary>
/// Idempotency-Key records in memory, for tests, with the real stores' compare-and-swap rules.
/// Shared by the unit and API suites (linked into the API test project). <see cref="BeforeGet"/>
/// runs before a read, to simulate a concurrent request between a failed create and the read.
/// </summary>
public sealed class InMemoryIdempotencyStore : IIdempotencyStore, IIdempotencyEraser
{
    private readonly Lock _gate = new();
    private readonly Dictionary<(string UserId, string Id), VersionedIdempotencyRecord> _records = new();

    public Action? BeforeGet { get; set; }

    public int ReleaseCount { get; private set; }

    /// <summary>When set, the write that marks a record completed fails with it and changes nothing.</summary>
    public Exception? FailCompleteWith { get; set; }

    public IReadOnlyList<IdempotencyRecord> All
    {
        get
        {
            lock (_gate)
            {
                return _records.Values.Select(v => v.Record).ToList();
            }
        }
    }

    /// <summary>Puts a record in place as it is, for a test's starting state.</summary>
    public void Put(IdempotencyRecord record)
    {
        lock (_gate)
        {
            _records[(record.UserId, record.Id)] = new(record, NewVersion());
        }
    }

    public Task<string?> TryCreateAsync(IdempotencyRecord record, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            var key = (record.UserId, record.Id);
            if (_records.ContainsKey(key))
            {
                return Task.FromResult<string?>(null);
            }

            var version = NewVersion();
            _records[key] = new(record, version);
            return Task.FromResult<string?>(version);
        }
    }

    public Task<VersionedIdempotencyRecord?> GetAsync(string userId, string id, CancellationToken cancellationToken)
    {
        BeforeGet?.Invoke();
        lock (_gate)
        {
            return Task.FromResult(_records.GetValueOrDefault((userId, id)));
        }
    }

    public Task<string?> TryReplaceAsync(IdempotencyRecord record, string version, CancellationToken cancellationToken)
    {
        // Like the Cosmos SDK, a cancelled token fails the call before anything is written.
        cancellationToken.ThrowIfCancellationRequested();
        if (record.IsCompleted && FailCompleteWith is { } failure)
        {
            return Task.FromException<string?>(failure);
        }

        lock (_gate)
        {
            var key = (record.UserId, record.Id);
            if (!_records.TryGetValue(key, out var stored) || stored.Version != version)
            {
                return Task.FromResult<string?>(null);
            }

            var next = NewVersion();
            _records[key] = new(record, next);
            return Task.FromResult<string?>(next);
        }
    }

    public Task ReleaseAsync(string userId, string id, string version, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            ReleaseCount++;
            if (_records.TryGetValue((userId, id), out var stored) && stored.Version == version)
            {
                _records.Remove((userId, id));
            }

            return Task.CompletedTask;
        }
    }

    public Task<int> DeleteAllRecordsAsync(string userId, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            var mine = _records.Keys.Where(k => k.UserId == userId).ToList();
            foreach (var key in mine)
            {
                _records.Remove(key);
            }

            return Task.FromResult(mine.Count);
        }
    }

    private static string NewVersion() => Guid.NewGuid().ToString("N");
}
