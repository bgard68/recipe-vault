using System.Collections.Concurrent;
using RecipeVault.Application.Freshness;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Application.Sharing;

/// <summary>
/// Keeps the hashes of all links in memory, so that a made-up one is refused without asking the database:
/// otherwise anybody could keep a database awake, which is billed by the hour, with one such request every few
/// minutes. A cap on those requests instead would be used up by the same person, and then refuse the links
/// that people were really given.
/// <para>
/// Nobody is refused by an old list. A hash that is not in it is refused only when no link was made since the
/// read of the list began, which a number tells for this process and the mark for the others. Both are compared
/// for being the same and not for being earlier, so a clock that is set back changes nothing. After a link was
/// made the list is read again, but not more than once per <see cref="BetweenReads"/>; until then the store is
/// asked about the one hash, which costs next to nothing and finds every link there is.
/// </para>
/// <para>
/// A hash that is in the list says nothing yet: the store is asked, as it was without this, so a link that is
/// turned off stops at once.
/// </para>
/// </summary>
/// <param name="readAll">The hashes of all links; null when there are too many to keep.</param>
/// <param name="made">Set whenever a link was made.</param>
/// <param name="readAgainAfter">For links that came into the database by another way than the app.</param>
/// <param name="clock">The time.</param>
public sealed class KnownShareLinks(
    Func<CancellationToken, Task<IReadOnlyCollection<string>?>> readAll,
    ChangeMark made,
    TimeSpan readAgainAfter,
    TimeProvider clock) : ShareLinkFilter
{
    /// <summary>So that links that are made one after another do not make everybody's made-up ones read the whole list.</summary>
    public static readonly TimeSpan BetweenReads = TimeSpan.FromMinutes(1);

    /// <summary>
    /// How long the list is left alone after it could not be read twice in a row. Once may be a connection that
    /// was cut, and the next try works.
    /// </summary>
    public static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(5);

    private readonly Lock _gate = new();
    private long _madeHere;
    private volatile Known? _known;
    private Loading? _loading;
    private int _failures;
    private DateTimeOffset _failedAt;

    /// <exception cref="RecipeStoreException">The list cannot be read.</exception>
    public override async Task<bool> MayExistAsync(string tokenHash, CancellationToken cancellationToken)
    {
        if (_known?.Has(tokenHash) == true)
        {
            return true;
        }

        // Without the mark no list can be trusted to have every link, so the store has to say. Whoever asks has
        // the link already, so it was made before this moment.
        var madeHere = Interlocked.Read(ref _madeHere);
        if (made.Last() is not { } last)
        {
            return true;
        }

        return ListFor(new Moment(madeHere, last)) is not { } list
            || (await list.WaitAsync(cancellationToken)).MayHave(tokenHash);
    }

    /// <summary>Also covers a list that is being read at this moment, which may have missed the link.</summary>
    public override void LinkMade()
    {
        Interlocked.Increment(ref _madeHere);
        made.Set();
    }

    /// <summary>So that somebody who goes on asking for a link that was turned off costs one read and not one each time.</summary>
    public override void Forget(string tokenHash) => _known?.Hashes?.TryRemove(tokenHash, out _);

    /// <summary>A list that has every link there was at <paramref name="asked"/>; null when the store is to be asked instead.</summary>
    private Task<Known>? ListFor(Moment asked)
    {
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            if (_loading is { } loading)
            {
                return loading.Moment == asked ? loading.Task : null;
            }

            // Too many to keep says nothing about any link, whatever was made since.
            if (_known is { } known && IsWithin(readAgainAfter, known.ReadAt, now)
                && (known.Hashes is null || known.Moment == asked))
            {
                return Task.FromResult(known);
            }

            // The store is asked about the one hash instead, so that a link opens the moment the store is back.
            if ((_failures >= 2 && IsWithin(RetryDelay, _failedAt, now))
                || (_known is { } old && old.Moment != asked && IsWithin(BetweenReads, old.ReadAt, now)))
            {
                return null;
            }

            // Not with the caller's token: others wait for the same read, and it is over in seconds anyway.
            var task = Detached.Run(() => LoadAsync(asked, now));
            _loading = new Loading(asked, task);
            return task;
        }
    }

    private async Task<Known> LoadAsync(Moment moment, DateTimeOffset readAt)
    {
        try
        {
            var hashes = await readAll(CancellationToken.None);
            var known = new Known(moment, readAt, hashes is null ? null : Set(hashes));
            lock (_gate)
            {
                _known = known;
                _loading = null;
                _failures = 0;
            }

            return known;
        }
        catch
        {
            lock (_gate)
            {
                _loading = null;
                _failures++;
                _failedAt = clock.GetUtcNow();
            }

            throw;
        }
    }

    /// <summary>A time that lies ahead is one from before the clock was set back, and then nobody knows how long ago it was.</summary>
    private static bool IsWithin(TimeSpan time, DateTimeOffset since, DateTimeOffset now) => now >= since && now - since < time;

    private static ConcurrentDictionary<string, bool> Set(IReadOnlyCollection<string> hashes) =>
        new(hashes.Select(hash => KeyValuePair.Create(hash, true)), StringComparer.Ordinal);

    /// <summary>What was known of new links: how many were made here, and what the mark said.</summary>
    private readonly record struct Moment(long MadeHere, DateTimeOffset Mark);

    /// <summary><paramref name="Moment"/> and <paramref name="ReadAt"/> are from before the read began.</summary>
    private sealed record Known(Moment Moment, DateTimeOffset ReadAt, ConcurrentDictionary<string, bool>? Hashes)
    {
        public bool Has(string tokenHash) => Hashes?.ContainsKey(tokenHash) == true;

        public bool MayHave(string tokenHash) => Hashes is null || Hashes.ContainsKey(tokenHash);
    }

    private sealed record Loading(Moment Moment, Task<Known> Task);
}
