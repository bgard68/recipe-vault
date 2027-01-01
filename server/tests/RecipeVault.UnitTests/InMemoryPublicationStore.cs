using RecipeVault.Application.Publishing;

namespace RecipeVault.Tests;

/// <summary>
/// The publications in memory, for tests, held to <see cref="PublicationStoreContract"/> like the real
/// stores. Shared by the unit and API suites (linked into the API test project). <see cref="Before"/> and
/// <see cref="After"/> run around every call with its name, to fail it, to hold it open or to run another
/// request at exactly that point; <see cref="After"/> once the store has done its part.
/// </summary>
public sealed class InMemoryPublicationStore : IPublicationStore
{
    public const string List = "list";
    public const string Get = "get";
    public const string Save = "save";
    public const string Delete = "delete";
    public const string Photo = "photo";

    private readonly Lock _gate = new();
    private readonly Dictionary<(string OwnerId, string RecipeId), (VersionedPublication Stored, PublicPhoto? Photo)> _all = [];
    private readonly List<string> _calls = [];

    public Func<string, Task>? Before { get; set; }

    public Func<string, Task>? After { get; set; }

    /// <summary>Everything stored, whoever's it is.</summary>
    public IReadOnlyList<Publication> All
    {
        get
        {
            lock (_gate)
            {
                return _all.Values.Select(p => p.Stored.Publication).ToList();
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

    public Task<IReadOnlyList<VersionedPublication>> ListAsync(CancellationToken cancellationToken) =>
        CallAsync<IReadOnlyList<VersionedPublication>>(List, () => _all.Values.Select(p => p.Stored).ToList(), cancellationToken);

    public Task<VersionedPublication?> GetAsync(string ownerId, string recipeId, CancellationToken cancellationToken) =>
        CallAsync<VersionedPublication?>(Get, () => _all.GetValueOrDefault((ownerId, recipeId)).Stored, cancellationToken);

    public Task<bool> TrySaveAsync(
        Publication publication, VersionedPublication? replaces, PublicPhoto? photo, CancellationToken cancellationToken)
    {
        if (publication.Content.Photo != photo?.Hash)
        {
            throw new ArgumentException("A publication is saved with the picture it names.", nameof(photo));
        }

        return CallAsync(
            Save,
            () =>
            {
                var key = (publication.OwnerId, publication.RecipeId);
                if (_all.GetValueOrDefault(key).Stored?.Version != replaces?.Version)
                {
                    return false;
                }

                _all[key] = (new VersionedPublication(publication, Guid.NewGuid().ToString("N")), photo);
                return true;
            },
            cancellationToken);
    }

    public Task<bool> TryDeleteAsync(VersionedPublication stored, CancellationToken cancellationToken) =>
        CallAsync(
            Delete,
            () =>
            {
                var key = (stored.Publication.OwnerId, stored.Publication.RecipeId);
                return !_all.TryGetValue(key, out var found) || (found.Stored.Version == stored.Version && _all.Remove(key));
            },
            cancellationToken);

    public Task<PublicPhoto?> GetPhotoAsync(string ownerId, string recipeId, CancellationToken cancellationToken) =>
        CallAsync(Photo, () => _all.GetValueOrDefault((ownerId, recipeId)).Photo, cancellationToken);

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
