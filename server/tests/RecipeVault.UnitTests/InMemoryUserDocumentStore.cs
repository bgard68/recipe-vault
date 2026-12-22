using RecipeVault.Application.Recipes;
using RecipeVault.Application.UserDocuments;

namespace RecipeVault.Tests;

/// <summary>
/// The per-user documents in memory, for tests, with the real stores' compare-and-swap rules.
/// Shared by the unit and API suites (linked into the API test project).
/// </summary>
public sealed class InMemoryUserDocumentStore : IUserDocumentStore
{
    private readonly Lock _gate = new();
    private readonly Dictionary<(string UserId, string Kind), (object Document, string Version)> _documents = new();

    /// <summary>Runs once, before the next write, to simulate another request landing between a read and that write.</summary>
    public Action? BeforeNextWrite { get; set; }

    /// <summary>When set, deleting a document of this kind is throttled and changes nothing.</summary>
    public string? FailDeleteOf { get; set; }

    /// <summary>Which users have which kinds, in order.</summary>
    public IReadOnlyList<(string UserId, string Kind)> Keys
    {
        get
        {
            lock (_gate)
            {
                return _documents.Keys.Order().ToList();
            }
        }
    }

    public Task<VersionedUserDocument<T>?> GetAsync<T>(string userId, string kind, CancellationToken cancellationToken)
        where T : class
    {
        lock (_gate)
        {
            return Task.FromResult(_documents.TryGetValue((userId, kind), out var stored)
                ? new VersionedUserDocument<T>((T)stored.Document, stored.Version)
                : null);
        }
    }

    public Task<string?> TryCreateAsync<T>(string userId, string kind, T document, CancellationToken cancellationToken)
        where T : class =>
        Task.FromResult(WriteIf(userId, kind, document, expectedVersion: null));

    public Task<string?> TryReplaceAsync<T>(string userId, string kind, T document, string version, CancellationToken cancellationToken)
        where T : class =>
        Task.FromResult(WriteIf(userId, kind, document, version));

    public Task DeleteAsync(string userId, string kind, CancellationToken cancellationToken)
    {
        if (kind == FailDeleteOf)
        {
            throw new RecipeStoreException(RecipeStoreFailureKind.Throttled, TimeSpan.FromSeconds(3), null, new TimeoutException());
        }

        lock (_gate)
        {
            _documents.Remove((userId, kind));
            return Task.CompletedTask;
        }
    }

    /// <summary>Writes when the stored version is the expected one (null: nothing stored).</summary>
    private string? WriteIf(string userId, string kind, object document, string? expectedVersion)
    {
        var before = BeforeNextWrite;
        BeforeNextWrite = null;
        before?.Invoke();
        lock (_gate)
        {
            var current = _documents.TryGetValue((userId, kind), out var stored) ? stored.Version : null;
            if (current != expectedVersion)
            {
                return null;
            }

            var version = $"\"{Guid.NewGuid():N}\"";
            _documents[(userId, kind)] = (document, version);
            return version;
        }
    }
}
