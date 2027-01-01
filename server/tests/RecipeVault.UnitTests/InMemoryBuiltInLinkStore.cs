using RecipeVault.Application.Publishing;

namespace RecipeVault.Tests;

/// <summary>
/// The links in memory, for tests, held to <see cref="BuiltInLinkStoreContract"/> like the real stores.
/// <see cref="Before"/> and <see cref="After"/> run around every call with its name, as in
/// <see cref="InMemoryPublicationStore"/>.
/// </summary>
public sealed class InMemoryBuiltInLinkStore : IBuiltInLinkStore
{
    public const string Get = "get";
    public const string Save = "save";
    public const string Delete = "delete";

    private readonly Lock _gate = new();
    private readonly List<string> _calls = [];
    private VersionedBuiltInLinks? _stored;

    public Func<string, Task>? Before { get; set; }

    public Func<string, Task>? After { get; set; }

    /// <summary>What is stored, whoever's it is; null when nothing is.</summary>
    public BuiltInLinks? Stored
    {
        get
        {
            lock (_gate)
            {
                return _stored?.Value;
            }
        }
    }

    /// <summary>How often the call with this name was made.</summary>
    public int CallsOf(string name)
    {
        lock (_gate)
        {
            return _calls.Count(c => c == name);
        }
    }

    public Task<VersionedBuiltInLinks?> GetAsync(CancellationToken cancellationToken) => CallAsync(Get, () => _stored, cancellationToken);

    public Task<bool> TrySaveAsync(BuiltInLinks links, VersionedBuiltInLinks? replaces, CancellationToken cancellationToken) =>
        CallAsync(
            Save,
            () =>
            {
                if (_stored?.Version != replaces?.Version)
                {
                    return false;
                }

                // A copy, as a real store makes one: a caller who goes on changing theirs changes nothing here.
                var copy = links.Links.ToDictionary(
                    l => l.Key, l => l.Value with { KeepBoth = l.Value.KeepBoth.ToList() }, StringComparer.Ordinal);
                _stored = new VersionedBuiltInLinks(links with { Links = copy }, Guid.NewGuid().ToString("N"));
                return true;
            },
            cancellationToken);

    public Task<bool> TryDeleteAsync(VersionedBuiltInLinks stored, CancellationToken cancellationToken) =>
        CallAsync(
            Delete,
            () =>
            {
                if (_stored is not null && _stored.Version != stored.Version)
                {
                    return false;
                }

                _stored = null;
                return true;
            },
            cancellationToken);

    private async Task<T> CallAsync<T>(string name, Func<T> call, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            _calls.Add(name);
        }

        if (Before is { } before)
        {
            await before(name);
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
            await after(name);
        }

        return result;
    }
}
