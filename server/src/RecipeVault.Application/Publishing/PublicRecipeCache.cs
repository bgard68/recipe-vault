using System.Security.Cryptography;
using RecipeVault.Application.Freshness;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Application.Publishing;

/// <summary>Everything that is public at one moment, and the answer that lists it, written once.</summary>
public sealed class PublicRecipeSnapshot
{
    private readonly IReadOnlyDictionary<string, BuiltInLink> _links;

    /// <param name="publications">What one owner made public.</param>
    /// <param name="links">That owner's links to the app's recipes; null when there are none.</param>
    public PublicRecipeSnapshot(IEnumerable<Publication> publications, BuiltInLinks? links = null)
    {
        _links = links?.Links ?? BuiltInLinkDocument.None;
        var off = _links.Where(l => l.Value.Hidden).ToList();
        var recipesOff = off.Select(l => l.Value.RecipeId).ToHashSet(StringComparer.Ordinal);
        Publications = publications
            .Where(p => p.ForNewAccounts || !recipesOff.Contains(p.RecipeId))
            .Select(p => recipesOff.Contains(p.RecipeId) ? p with { InDemo = false } : p)
            .OrderBy(p => p.PublishedAt, StringComparer.Ordinal)
            .ThenBy(p => p.PublicId, StringComparer.Ordinal)
            .ToList();
        Json = PublicRecipeJson.Serialize(new
        {
            recipes = Publications.Select(p => PublicRecipe.From(p, BuiltInIdOf(p))).ToList(),
            hidden = off.Count == 0 ? null : off.Select(l => l.Key).Order(StringComparer.Ordinal).ToList(),
        });
        Tag = Convert.ToHexStringLower(SHA256.HashData(Json.Span))[..32];
    }

    public static PublicRecipeSnapshot Empty { get; } = new([]);

    /// <summary>
    /// Oldest first. One that the owner turned off is not in the demo here, whatever is stored with it, and
    /// not in this list at all unless new accounts get it. Holds the owner's id, so only <see cref="Json"/>
    /// may leave the API.
    /// </summary>
    public IReadOnlyList<Publication> Publications { get; }

    /// <summary>
    /// <c>{ "recipes": [...], "hidden": [...] }</c>: each a <see cref="PublicRecipe"/>, and the ids of the
    /// app's recipes that are turned off, left out when there are none.
    /// </summary>
    public ReadOnlyMemory<byte> Json { get; }

    /// <summary>Changes whenever <see cref="Json"/> does.</summary>
    public string Tag { get; }

    /// <summary>The app's recipe that a publication stands for, also while that is turned off; null for an ordinary one.</summary>
    internal string? BuiltInIdOf(Publication publication) => _links.BuiltInIdOf(publication.RecipeId);
}

/// <summary>
/// The public recipes in memory, because anyone may ask for them as often as they like and the store's
/// free throughput is small. Only those of the configured owner: one left behind by another account, or
/// by the owner while publishing was off, does not come back.
/// <para>
/// Every change drops the snapshot (<see cref="ChangeAsync"/>), and it is read again after
/// <see cref="Lifetime"/> anyway, unless <paramref name="upkeep"/> says that it may stay. Requests share
/// one load. A load that was running when something changed may have read the old state, so its result is
/// not kept and no later request joins it.
/// </para>
/// </summary>
/// <param name="store">The publications.</param>
/// <param name="owner">Whose publications count.</param>
/// <param name="clock">The time.</param>
/// <param name="links">The owner's links to the app's recipes.</param>
/// <param name="upkeep">For a database that should sleep while nobody uses it; null reads again every time.</param>
public sealed class PublicRecipeCache(
    IPublicationStore store, PublishingOwner owner, TimeProvider clock, IBuiltInLinkStore links, PublicRecipeUpkeep? upkeep = null)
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
            if (_loaded is { } loaded && loaded.OwnerId == ownerId && now - loaded.CheckedAt < Lifetime)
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
                var old = _loaded?.OwnerId == ownerId ? _loaded : null;
                _loading = new Loading(ownerId, Detached.Run(() => LoadAsync(ownerId, number, old)));
            }

            load = _loading.Task;
        }

        // Others may be waiting for the same load, so a caller who leaves does not cancel it.
        return await load.WaitAsync(cancellationToken);
    }

    /// <summary>
    /// Runs a change of what is public, or of the links, and then drops the snapshot. Also when the change
    /// failed or was cancelled: the store may have made it all the same.
    /// </summary>
    internal async Task<T> ChangeAsync<T>(Func<Task<T>> change)
    {
        // Before and not after: a process that ends in the middle must have told the others.
        upkeep?.BeforeChange();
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

    /// <param name="ownerId">Whose publications.</param>
    /// <param name="number">This load's number.</param>
    /// <param name="old">What was in memory until now, if it was of the same owner.</param>
    private async Task<PublicRecipeSnapshot> LoadAsync(string ownerId, long number, Loaded? old)
    {
        try
        {
            var startedAt = clock.GetUtcNow();
            if (old is not null && upkeep?.MayKeep(old.ReadAt, startedAt) == true)
            {
                Keep(old with { CheckedAt = startedAt }, number);
                return old.Snapshot;
            }

            // The links first: turning a recipe on saves the publication and then clears "hidden", so this
            // order can only miss it for a moment. Without the links a hidden recipe would show, so a load
            // that cannot read them fails as a whole.
            var linked = (await links.GetAsync(CancellationToken.None))?.Value;
            var stored = await store.ListAsync(CancellationToken.None);
            var snapshot = new PublicRecipeSnapshot(
                stored.Select(s => s.Publication).Where(p => p.OwnerId == ownerId), linked?.OwnerId == ownerId ? linked : null);
            Keep(new Loaded(ownerId, snapshot, ReadAt: startedAt, CheckedAt: startedAt), number);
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

    /// <summary>Only of the last load: nothing was changed since it began.</summary>
    private void Keep(Loaded loaded, long number)
    {
        lock (_gate)
        {
            if (number == _last)
            {
                _loaded = loaded;
                _loading = null;
                _failed = null;
            }
        }
    }

    /// <summary><paramref name="CheckedAt"/> is when it was last known to be right, <paramref name="ReadAt"/> when the store was asked.</summary>
    private sealed record Loaded(string OwnerId, PublicRecipeSnapshot Snapshot, DateTimeOffset ReadAt, DateTimeOffset CheckedAt);

    private sealed record Loading(string OwnerId, Task<PublicRecipeSnapshot> Task);

    private sealed record Failed(Exception Error, DateTimeOffset RetryAt);
}
