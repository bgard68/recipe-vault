using System.Security.Cryptography;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Application.Publishing;

/// <summary>Everything that is public at one moment, and the answer that lists it, written once.</summary>
public sealed class PublicRecipeSnapshot
{
    public PublicRecipeSnapshot(IEnumerable<Publication> publications)
    {
        Publications = publications
            .OrderBy(p => p.PublishedAt, StringComparer.Ordinal)
            .ThenBy(p => p.PublicId, StringComparer.Ordinal)
            .ToList();
        Json = PublicRecipeJson.Serialize(new { recipes = Publications.Select(PublicRecipe.From).ToList() });
        Tag = Convert.ToHexStringLower(SHA256.HashData(Json.Span))[..32];
    }

    public static PublicRecipeSnapshot Empty { get; } = new([]);

    /// <summary>Oldest first. Holds the owner's id, so only <see cref="Json"/> may leave the API.</summary>
    public IReadOnlyList<Publication> Publications { get; }

    /// <summary><c>{ "recipes": [...] }</c>, each a <see cref="PublicRecipe"/>.</summary>
    public ReadOnlyMemory<byte> Json { get; }

    /// <summary>Changes whenever <see cref="Json"/> does.</summary>
    public string Tag { get; }
}

/// <summary>
/// The public recipes in memory, because anyone may ask for them as often as they like and the store's
/// free throughput is small. Only those of the configured owner: one left behind by another account, or
/// by the owner while publishing was off, does not come back.
/// <para>
/// Every change drops the snapshot (<see cref="ChangeAsync"/>), and it is read again after
/// <see cref="Lifetime"/> anyway. Requests share one load. A load that was running when something
/// changed may have read the old state, so its result is not kept and no later request joins it.
/// </para>
/// </summary>
public sealed class PublicRecipeCache(IPublicationStore store, PublishingOwner owner, TimeProvider clock)
{
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(10);

    /// <summary>How long the store is left alone after a load failed, so that visitors do not add to its trouble.</summary>
    public static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(10);

    private readonly Lock _gate = new();
    private Loaded? _loaded;
    private Failed? _failed;
    private Loading? _loading;

    /// <summary>The number of the last load that was started; a change takes one too, which makes a running load an old one.</summary>
    private long _last;

    /// <exception cref="RecipeStoreException">The store cannot be read, or could not a moment ago.</exception>
    public async Task<PublicRecipeSnapshot> GetAsync(CancellationToken cancellationToken)
    {
        if (owner.UserId is not { } ownerId)
        {
            return PublicRecipeSnapshot.Empty;
        }

        Task<PublicRecipeSnapshot> load;
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            if (_loaded is { } loaded && loaded.OwnerId == ownerId && now - loaded.At < Lifetime)
            {
                return loaded.Snapshot;
            }

            if (_loading?.OwnerId != ownerId)
            {
                if (_failed is { } failed && now < failed.RetryAt)
                {
                    throw new RecipeStoreException(
                        RecipeStoreFailureKind.Unavailable, failed.RetryAt - now, activityId: null, failed.Error);
                }

                // On another thread, so that nothing of it runs while the lock is held.
                var number = ++_last;
                _loading = new Loading(ownerId, Task.Run(() => LoadAsync(ownerId, number), CancellationToken.None));
            }

            load = _loading.Task;
        }

        // Others may be waiting for the same load, so a caller who leaves does not cancel it.
        return await load.WaitAsync(cancellationToken);
    }

    /// <summary>
    /// Runs a change of what is public and then drops the snapshot. Also when the change failed or was
    /// cancelled: the store may have made it all the same.
    /// </summary>
    internal async Task<T> ChangeAsync<T>(Func<Task<T>> change)
    {
        try
        {
            return await change();
        }
        finally
        {
            Drop();
        }
    }

    /// <summary>
    /// For a removal that found nothing to change: an earlier one may have landed after it was given up,
    /// and after a visitor had loaded the snapshot again. Only for the owner's own requests, or every
    /// user's delete would make the public recipes load again.
    /// </summary>
    internal void DropFor(string ownerId)
    {
        if (owner.IsOwner(ownerId))
        {
            Drop();
        }
    }

    private void Drop()
    {
        lock (_gate)
        {
            _last++;
            _loaded = null;
            _loading = null;
            _failed = null;
        }
    }

    private async Task<PublicRecipeSnapshot> LoadAsync(string ownerId, long number)
    {
        try
        {
            var startedAt = clock.GetUtcNow();
            var stored = await store.ListAsync(CancellationToken.None);
            var snapshot = new PublicRecipeSnapshot(stored.Select(s => s.Publication).Where(p => p.OwnerId == ownerId));
            lock (_gate)
            {
                if (number == _last)
                {
                    _loaded = new Loaded(ownerId, snapshot, startedAt);
                    _loading = null;
                    _failed = null;
                }
            }

            return snapshot;
        }
        catch (Exception error)
        {
            lock (_gate)
            {
                if (number == _last)
                {
                    _loading = null;
                    _failed = new Failed(error, clock.GetUtcNow() + RetryDelay);
                }
            }

            throw;
        }
    }

    private sealed record Loaded(string OwnerId, PublicRecipeSnapshot Snapshot, DateTimeOffset At);

    private sealed record Loading(string OwnerId, Task<PublicRecipeSnapshot> Task);

    private sealed record Failed(Exception Error, DateTimeOffset RetryAt);
}
