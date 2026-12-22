using RecipeVault.Application.Sharing;

namespace RecipeVault.Tests;

/// <summary>
/// Shares in memory, for tests, held to <see cref="RecipeShareStoreContract"/> like the real
/// stores. Shared by the unit and API suites (linked into the API test project).
/// <see cref="Before"/> and <see cref="After"/> run around every call with its number (from 1), to
/// fail it or to run another request at exactly that point; After runs once the call has written.
/// </summary>
public sealed class InMemoryRecipeShareStore : IRecipeShareStore
{
    private readonly Lock _gate = new();
    private readonly Dictionary<(string UserId, string RecipeId), VersionedRecipeShare> _shares = [];
    private readonly Dictionary<string, (ShareLookup Lookup, bool Pending)> _lookups = new(StringComparer.Ordinal);
    private int _calls;

    public Func<int, Task>? Before { get; set; }

    public Func<int, Task>? After { get; set; }

    /// <summary>
    /// The next save is written but answers false, once: as when its answer was lost, and the store
    /// client sent it again and was told that the record had changed.
    /// </summary>
    public bool LoseNextSaveAnswer { get; set; }

    /// <summary>How many store calls were made since the last <see cref="ResetCalls"/>.</summary>
    public int Calls => _calls;

    public IReadOnlyList<RecipeShare> Shares
    {
        get
        {
            lock (_gate)
            {
                return _shares.Values.Select(s => s.Share).ToList();
            }
        }
    }

    public IReadOnlyList<(ShareLookup Lookup, bool Pending)> Lookups
    {
        get
        {
            lock (_gate)
            {
                return _lookups.Values.ToList();
            }
        }
    }

    public void ResetCalls() => _calls = 0;

    public Task<VersionedRecipeShare?> GetAsync(string userId, string recipeId, CancellationToken cancellationToken) =>
        CallAsync(() => _shares.GetValueOrDefault((userId, recipeId)), cancellationToken);

    public Task<bool> TrySaveAsync(RecipeShare share, string? version, CancellationToken cancellationToken) =>
        CallAsync(() =>
        {
            var key = (share.UserId, share.RecipeId);
            if (_shares.GetValueOrDefault(key)?.Version != version)
            {
                return false;
            }

            _shares[key] = new VersionedRecipeShare(share, Guid.NewGuid().ToString("N"));
            var answered = !LoseNextSaveAnswer;
            LoseNextSaveAnswer = false;
            return answered;
        }, cancellationToken);

    public Task<bool> TryDeleteAsync(string userId, string recipeId, string version, CancellationToken cancellationToken) =>
        CallAsync(() =>
        {
            var current = _shares.GetValueOrDefault((userId, recipeId));
            if (current is not null && current.Version != version)
            {
                return false;
            }

            _shares.Remove((userId, recipeId));
            return true;
        }, cancellationToken);

    public Task<IReadOnlyList<string>> ListRecipeIdsAsync(string userId, CancellationToken cancellationToken) =>
        CallAsync<IReadOnlyList<string>>(
            () => _shares.Keys.Where(k => k.UserId == userId).Select(k => k.RecipeId).ToList(),
            cancellationToken);

    public Task AddPendingLookupAsync(ShareLookup lookup, CancellationToken cancellationToken) =>
        CallAsync(() => _lookups[lookup.TokenHash] = (lookup, true), cancellationToken);

    public Task<bool> ConfirmLookupAsync(ShareLookup lookup, CancellationToken cancellationToken) =>
        CallAsync(() =>
        {
            if (!_lookups.ContainsKey(lookup.TokenHash))
            {
                return false;
            }

            _lookups[lookup.TokenHash] = (lookup, false);
            return true;
        }, cancellationToken);

    public Task<ShareLookup?> GetLookupAsync(string tokenHash, CancellationToken cancellationToken) =>
        CallAsync(() => _lookups.TryGetValue(tokenHash, out var found) ? found.Lookup : null, cancellationToken);

    public Task DeleteLookupAsync(string tokenHash, CancellationToken cancellationToken) =>
        CallAsync(() => _lookups.Remove(tokenHash), cancellationToken);

    private async Task<T> CallAsync<T>(Func<T> call, CancellationToken cancellationToken)
    {
        var number = Interlocked.Increment(ref _calls);
        if (Before is { } before)
        {
            await before(number);
        }

        // Like the real stores: a call for a request that was abandoned does nothing.
        cancellationToken.ThrowIfCancellationRequested();
        T result;
        lock (_gate)
        {
            result = call();
        }

        if (After is { } after)
        {
            await after(number);
        }

        return result;
    }
}
