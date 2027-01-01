using Microsoft.Extensions.Options;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Counts the bytes read from the database per caller and UTC day, so that one caller is refused long before
/// <see cref="DatabaseTraffic"/> has to refuse everybody. Users and addresses are counted apart: anybody can have
/// many addresses, and must not fill up the table that the users are in.
/// </summary>
internal sealed class CallerTraffic(TimeProvider clock, IOptions<DatabaseUsageOptions> options, ILogger<CallerTraffic> logger)
{
    private readonly long _readLimit = options.Value.CallerReadMegabytes * DatabaseUsageOptions.BytesPerMegabyte;
    private readonly long _saveLimit = options.Value.CallerSaveMegabytes * DatabaseUsageOptions.BytesPerMegabyte;
    private readonly Lock _gate = new();
    private readonly DailyByteTable _users = new();
    private readonly DailyByteTable _addresses = new();

    private DateOnly _day;

    /// <summary>Counts bytes that have arrived. Called while the driver reads, so it does next to nothing.</summary>
    public void Add(DatabaseCaller caller, long bytes)
    {
        long before;
        lock (_gate)
        {
            StartNewDayIfDue();
            var table = TableOf(caller);
            before = table.Used(caller.Key);
            table.Add(caller.Key, bytes);
        }

        WarnWhenPassed(_readLimit, "reads");
        if (!caller.ByAddress)
        {
            WarnWhenPassed(_saveLimit, "saves");
        }

        void WarnWhenPassed(long limit, string what)
        {
            if (before < limit && before + bytes >= limit)
            {
                // Not which one: the log holds no user id and no address.
                logger.LogWarning(
                    "One {Caller} read {Megabytes} MB from the database today: its {What} are refused until midnight UTC",
                    caller.ByAddress ? "address" : "user",
                    limit / DatabaseUsageOptions.BytesPerMegabyte,
                    what);
            }
        }
    }

    /// <summary>Bytes read today. For one of more callers than the table holds, those of all whom it does not hold.</summary>
    public long Used(DatabaseCaller caller)
    {
        lock (_gate)
        {
            StartNewDayIfDue();
            return TableOf(caller).Used(caller.Key);
        }
    }

    /// <summary>Null when the caller may read, or save, otherwise for how many seconds, at least 1, it may not.</summary>
    public int? SecondsUntilAllowed(DatabaseCaller caller, bool saves = false)
    {
        lock (_gate)
        {
            // The same reading of the clock for both, or the wait could be for the midnight after the right one.
            var now = StartNewDayIfDue();
            return TableOf(caller).Used(caller.Key) >= (saves ? _saveLimit : _readLimit)
                ? (int)Math.Ceiling((now.Date.AddDays(1) - now).TotalSeconds)
                : null;
        }
    }

    private DailyByteTable TableOf(DatabaseCaller caller) => caller.ByAddress ? _addresses : _users;

    /// <summary>Any other date, not only a later one, as in <see cref="DailyByteBudget"/>.</summary>
    private DateTime StartNewDayIfDue()
    {
        var now = clock.GetUtcNow().UtcDateTime;
        var today = DateOnly.FromDateTime(now);
        if (today != _day)
        {
            _day = today;
            _users.Clear();
            _addresses.Clear();
        }

        return now;
    }
}
