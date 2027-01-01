using Microsoft.Extensions.Options;

namespace RecipeVault.WebApi.Hosting;

/// <summary>Which of the daily budgets an answer is held to, besides the whole app's.</summary>
internal enum DailyByteKind
{
    /// <summary>Recipe lists, per signed-in user.</summary>
    Lists,

    /// <summary>The user's own pictures, per signed-in user.</summary>
    Photos,

    /// <summary>Everything else a signed-in user is sent.</summary>
    Other,

    /// <summary>Shared links opened, per client address and in total.</summary>
    Shared,

    /// <summary>The list of public recipes, per client address and in total.</summary>
    PublicRecipes,

    /// <summary>Their pictures: counted together with the list, and refused before it.</summary>
    PublicPhotos,
}

/// <summary>
/// Who an answer is counted for. <paramref name="Key"/> is a user id or an address key, only ever used
/// to look up a count in memory and never logged. <paramref name="MayBeCut"/> is false for a save.
/// </summary>
internal readonly record struct DailyByteCaller(DailyByteKind Kind, string Key, bool MayBeCut);

/// <summary>What ran out: <paramref name="ByApp"/> for the whole app's budget, else the caller's own.</summary>
internal readonly record struct DailyByteRefusal(DailyByteKind Kind, bool ByApp)
{
    /// <summary>
    /// For <c>Retry-After</c>: whole seconds, at least 1, until the midnight that ends the day whose
    /// budget is spent. Reading the clock again for it could give the midnight after that one.
    /// </summary>
    public int SecondsUntilReset { get; init; }
}

/// <summary>
/// Counts the bytes the API sends per UTC day and says when a budget (<see cref="DailyByteOptions"/>)
/// is spent. App Service F1 sends at most 165 MB a day and then answers every request with a 403 until
/// midnight UTC; the rate limits count requests, not bytes, so without this one account could spend it.
/// <para>
/// The counts live in this process's memory, like the rate limiter's: exact on F1 (one instance), and
/// back at zero after a restart, which App Service's own count is not.
/// </para>
/// </summary>
internal sealed class DailyByteBudget(
    TimeProvider clock,
    IOptionsMonitor<DailyByteOptions> options,
    ILogger<DailyByteBudget> logger)
{
    /// <summary>What an answer's status line and headers are taken to be; they are not measured.</summary>
    public const int HeaderBytesPerAnswer = 400;

    /// <summary>The single key of <see cref="_sharedInTotal"/> and <see cref="_publicInTotal"/>.</summary>
    private const string Everyone = "";

    private readonly Lock _gate = new();
    private readonly DailyByteTable _lists = new();
    private readonly DailyByteTable _photos = new();
    private readonly DailyByteTable _other = new();
    private readonly DailyByteTable _shared = new();
    private readonly DailyByteTable _sharedInTotal = new();
    private readonly DailyByteTable _public = new();
    private readonly DailyByteTable _publicInTotal = new();
    private long _app;
    private DateOnly _day;

    /// <summary>Everything sent today.</summary>
    public long UsedByApp
    {
        get
        {
            lock (_gate)
            {
                StartNewDayIfDue();
                return _app;
            }
        }
    }

    /// <summary>Whether the whole app's limit for lists and shared links is spent, which refuses them to everyone.</summary>
    public bool ListsAndSharedSpentByApp => UsedByApp >= Bytes(options.CurrentValue.AppRefuseListsAndSharedMegabytes);

    /// <summary>Counts an answer's headers for the app, as soon as its request arrives.</summary>
    public void CountHeaders() => TryCount(null, HeaderBytesPerAnswer);

    /// <summary>
    /// Lets the request in, counting its answer's headers for the caller, or says which budget is spent.
    /// </summary>
    public DailyByteRefusal? Admit(DailyByteCaller caller)
    {
        var limits = options.CurrentValue;
        List<string> ranOut = [];
        DailyByteRefusal? refusal;
        lock (_gate)
        {
            var now = StartNewDayIfDue();
            refusal = RefusalFor(caller, limits);
            if (refusal is null)
            {
                foreach (var budget in BudgetsOf(caller, limits))
                {
                    Charge(budget, HeaderBytesPerAnswer, ranOut);
                }
            }
            else if (caller.Kind is DailyByteKind.Lists or DailyByteKind.Photos)
            {
                // A refused list or picture tells the user that saving still works; when it does not, say so.
                refusal = RefusalFor(caller with { Kind = DailyByteKind.Other }, limits) ?? refusal;
            }

            refusal = refusal is { } refused ? refused with { SecondsUntilReset = SecondsUntilMidnight(now) } : null;
        }

        Log(ranOut);
        return refusal;
    }

    /// <summary>
    /// Counts bytes about to be sent, for the app and for <paramref name="caller"/> if there is one.
    /// False when they would take an answer that may be cut past its cut or the whole app's: then they
    /// must not be sent. A caller's budget that is cut is spent for the day.
    /// </summary>
    public bool TryCount(DailyByteCaller? caller, long bytes)
    {
        var limits = options.CurrentValue;
        var budgets = caller is { } known ? BudgetsOf(known, limits) : [];
        List<string> ranOut = [];
        var fits = true;
        lock (_gate)
        {
            StartNewDayIfDue();
            if (caller is { MayBeCut: true })
            {
                foreach (var budget in budgets.Where(b => b.Used + bytes > b.CutAt))
                {
                    fits = false;
                    Charge(budget, Math.Max(0, budget.CutAt - budget.Used), ranOut);
                }

                // Many callers, each within their own budgets, can still be too much together.
                fits &= _app + bytes <= Bytes(limits.AppCutMegabytes);
            }

            if (fits)
            {
                foreach (var budget in budgets)
                {
                    Charge(budget, bytes, ranOut);
                }

                ChargeApp(bytes, limits, ranOut);
            }
        }

        Log(ranOut);
        return fits;
    }

    /// <summary>
    /// Whole seconds from now until the counts start again, at least 1. For a refusal use its own
    /// <see cref="DailyByteRefusal.SecondsUntilReset"/>: by now the next day may have begun.
    /// </summary>
    public int SecondsUntilReset() => SecondsUntilMidnight(clock.GetUtcNow().UtcDateTime);

    /// <summary>Never 0: midnight itself belongs to the new day.</summary>
    private static int SecondsUntilMidnight(DateTime now) => (int)Math.Ceiling((now.Date.AddDays(1) - now).TotalSeconds);

    private static long Bytes(int megabytes) => megabytes * DailyByteOptions.BytesPerMegabyte;

    private Budget[] BudgetsOf(DailyByteCaller caller, DailyByteOptions limits) => caller.Kind switch
    {
        DailyByteKind.Lists =>
        [
            new("recipe lists of one user", _lists, caller.Key, Bytes(limits.UserListsRefuseMegabytes), Bytes(limits.UserListsCutMegabytes)),
        ],
        DailyByteKind.Photos =>
        [
            new("photos of one user", _photos, caller.Key, Bytes(limits.UserPhotosRefuseMegabytes), Bytes(limits.UserPhotosCutMegabytes)),
        ],
        DailyByteKind.Other =>
        [
            new("other answers to one user", _other, caller.Key, Bytes(limits.UserOtherRefuseMegabytes), Bytes(limits.UserOtherReadsCutMegabytes)),
        ],
        DailyByteKind.Shared =>
        [
            new("shared links to one address", _shared, caller.Key, Bytes(limits.SharedRefuseMegabytes), Bytes(limits.SharedCutMegabytes)),
            new("shared links in total", _sharedInTotal, Everyone, Bytes(limits.SharedInTotalRefuseMegabytes), Bytes(limits.SharedInTotalCutMegabytes)),
        ],
        DailyByteKind.PublicRecipes => PublicBudgets(caller.Key, "public recipes in total", limits.PublicInTotalRefuseMegabytes, limits),
        DailyByteKind.PublicPhotos => PublicBudgets(caller.Key, "public photos in total", limits.PublicInTotalRefusePhotosMegabytes, limits),
        _ => throw new ArgumentOutOfRangeException(nameof(caller), caller.Kind, "Unknown kind of answer."),
    };

    private Budget[] PublicBudgets(string address, string totalName, int refuseInTotal, DailyByteOptions limits) =>
    [
        new("public recipes to one address", _public, address, Bytes(limits.PublicRefuseMegabytes), Bytes(limits.PublicCutMegabytes)),
        new(totalName, _publicInTotal, Everyone, Bytes(refuseInTotal), Bytes(limits.PublicInTotalCutMegabytes)),
    ];

    private DailyByteRefusal? RefusalFor(DailyByteCaller caller, DailyByteOptions limits)
    {
        if (BudgetsOf(caller, limits).Any(b => b.Used >= b.RefuseAt))
        {
            return new DailyByteRefusal(caller.Kind, ByApp: false);
        }

        var appLimit = caller.Kind switch
        {
            DailyByteKind.Other => limits.AppRefuseOtherMegabytes,
            DailyByteKind.Photos or DailyByteKind.PublicPhotos => limits.AppRefusePhotosMegabytes,
            _ => limits.AppRefuseListsAndSharedMegabytes,
        };
        return _app >= Bytes(appLimit) ? new DailyByteRefusal(caller.Kind, ByApp: true) : null;
    }

    private static void Charge(Budget budget, long bytes, List<string> ranOut)
    {
        var before = budget.Used;
        budget.Table.Add(budget.Key, bytes);
        if (before < budget.RefuseAt && budget.Used >= budget.RefuseAt)
        {
            ranOut.Add(budget.Name);
        }
    }

    private void ChargeApp(long bytes, DailyByteOptions limits, List<string> ranOut)
    {
        var before = _app;
        _app += bytes;
        if (before < Bytes(limits.AppRefusePhotosMegabytes) && _app >= Bytes(limits.AppRefusePhotosMegabytes))
        {
            ranOut.Add("whole app, for photos");
        }

        if (before < Bytes(limits.AppRefuseListsAndSharedMegabytes) && _app >= Bytes(limits.AppRefuseListsAndSharedMegabytes))
        {
            ranOut.Add("whole app, for lists and shared links");
        }

        if (before < Bytes(limits.AppRefuseOtherMegabytes) && _app >= Bytes(limits.AppRefuseOtherMegabytes))
        {
            ranOut.Add("whole app, for other answers");
        }
    }

    /// <summary>
    /// Any other date, not only a later one: after a clock that was wrongly ahead is put right, waiting
    /// for the wrong date would leave the budgets spent until then.
    /// </summary>
    /// <returns>The UTC time it went by, which is on the day the counts are now for.</returns>
    private DateTime StartNewDayIfDue()
    {
        var now = clock.GetUtcNow().UtcDateTime;
        var today = DateOnly.FromDateTime(now);
        if (today == _day)
        {
            return now;
        }

        _day = today;
        _app = 0;
        _lists.Clear();
        _photos.Clear();
        _other.Clear();
        _shared.Clear();
        _sharedInTotal.Clear();
        _public.Clear();
        _publicInTotal.Clear();
        return now;
    }

    /// <summary>
    /// Once per budget and day, because a budget passes its limit only once: the refusals that follow
    /// are not logged. The budget's name only, never whose it is.
    /// </summary>
    private void Log(List<string> ranOut)
    {
        foreach (var name in ranOut)
        {
            logger.LogWarning("Daily byte budget used up until midnight UTC: {Budget}", name);
        }
    }

    private readonly record struct Budget(string Name, DailyByteTable Table, string Key, long RefuseAt, long CutAt)
    {
        public long Used => Table.Used(Key);
    }
}
