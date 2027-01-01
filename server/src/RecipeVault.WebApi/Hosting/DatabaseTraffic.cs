using Microsoft.Extensions.Options;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Counts the bytes read from the database per UTC day and says what is refused for the rest of it
/// (<see cref="DatabaseUsageOptions"/>). Over the month's allowance the whole database stops until the next
/// month. Not the same as <see cref="DailyByteBudget"/>, which counts what the API sends: a search reads all of
/// a user's recipes and may send none. And not the first limit that a single caller meets: that is
/// <see cref="CallerTraffic"/>.
/// <para>
/// Shared links have a part of their own, because anybody can open them, from any number of addresses: what they
/// read does not count against the photos and lists of who is signed in.
/// </para>
/// <para>
/// In this process's memory, as that one is, so it starts at zero after a restart.
/// </para>
/// </summary>
internal sealed class DatabaseTraffic(
    TimeProvider clock, IOptions<DatabaseUsageOptions> options, ILogger<DatabaseTraffic> logger)
{
    // As checked at the start: a bad value later on must not throw in the middle of a read.
    private readonly DatabaseUsageOptions _limits = options.Value;
    private readonly Lock _gate = new();
    private long _read;
    private long _readForShared;
    private DateOnly _day;

    /// <summary>Whether recipe lists are refused to everyone now.</summary>
    public bool ListsRefused => SecondsUntilAllowed(DailyByteKind.Lists) is not null;

    /// <summary>What was read today to open shared links.</summary>
    public long ReadForSharedLinks
    {
        get
        {
            lock (_gate)
            {
                StartNewDayIfDue();
                return _readForShared;
            }
        }
    }

    /// <summary>Counts bytes that have arrived. Called while the driver reads, so it does next to nothing.</summary>
    /// <param name="bytes">How many.</param>
    /// <param name="forSharedLink">Whether they were read to open one.</param>
    public void Add(long bytes, bool forSharedLink = false)
    {
        long before, sharedBefore;
        lock (_gate)
        {
            StartNewDayIfDue();
            (before, sharedBefore) = (_read, _readForShared);
            _read += bytes;
            _readForShared += forSharedLink ? bytes : 0;
        }

        if (forSharedLink)
        {
            WarnWhenPassed(sharedBefore, bytes, _limits.SharedMegabytes, "for shared links", "shared links are");
        }
        else
        {
            WarnWhenPassed(before - sharedBefore, bytes, _limits.RefusePhotosMegabytes, "from the database", "photos are");
            WarnWhenPassed(before - sharedBefore, bytes, _limits.RefuseListsMegabytes, "from the database", "recipe lists are");
        }

        WarnWhenPassed(before, bytes, _limits.DailyReadMegabytes, "from the database", "shared links are");
    }

    /// <summary>
    /// Null when an answer of this kind may be given, otherwise for how many seconds, at least 1, it may not.
    /// Saves, deletes and the other kinds are always given.
    /// </summary>
    public int? SecondsUntilAllowed(DailyByteKind kind)
    {
        lock (_gate)
        {
            // The same reading of the clock for both, or the wait could be for the midnight after the right one.
            var now = StartNewDayIfDue();
            var refused = kind switch
            {
                DailyByteKind.Photos => _read - _readForShared >= Bytes(_limits.RefusePhotosMegabytes),
                DailyByteKind.Lists => _read - _readForShared >= Bytes(_limits.RefuseListsMegabytes),
                DailyByteKind.Shared => _readForShared >= Bytes(_limits.SharedMegabytes) || _read >= Bytes(_limits.DailyReadMegabytes),
                _ => false,
            };
            return refused ? (int)Math.Ceiling((now.Date.AddDays(1) - now).TotalSeconds) : null;
        }
    }

    private static long Bytes(int megabytes) => megabytes * DatabaseUsageOptions.BytesPerMegabyte;

    /// <summary>Any other date, not only a later one, as in <see cref="DailyByteBudget"/>.</summary>
    private DateTime StartNewDayIfDue()
    {
        var now = clock.GetUtcNow().UtcDateTime;
        var today = DateOnly.FromDateTime(now);
        if (today != _day)
        {
            _day = today;
            _read = 0;
            _readForShared = 0;
        }

        return now;
    }

    /// <summary>Once a day, because a limit is passed only once.</summary>
    private void WarnWhenPassed(long before, long bytes, int megabytes, string where, string what)
    {
        if (before < Bytes(megabytes) && before + bytes >= Bytes(megabytes))
        {
            logger.LogWarning(
                "{Megabytes} MB were read {Where} today: {What} refused until midnight UTC", megabytes, where, what);
        }
    }
}
