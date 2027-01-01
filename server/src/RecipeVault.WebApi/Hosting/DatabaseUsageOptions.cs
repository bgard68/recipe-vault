namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// What the app may use of a hosted PostgreSQL, bound from the <c>DatabaseUsage</c> configuration section. The
/// defaults are for Neon's free plan: 100 compute-hours and 5 GB of traffic a month, and 1 GB of storage. They
/// hold only when the database is PostgreSQL. In megabytes of 1,000,000 bytes, the smaller of the two meanings.
/// <para>
/// What was read is counted in the memory of each process and starts at zero when one starts: a day with a
/// restart can read more than <see cref="DailyReadMegabytes"/>, and so can two processes that run side by side
/// while a new version takes over. The plan's own count, in its console, is the one that holds.
/// </para>
/// <para>
/// A known risk: two or more accounts together can end the photos and lists of others, and anybody may sign up
/// for several. One account can too, once a day: at its limit for saves it can still delete all its recipes, and
/// each is read once for that. Visitors who open shared links can only use up their own part.
/// </para>
/// </summary>
public sealed class DatabaseUsageOptions
{
    public const string SectionName = "DatabaseUsage";

    public const long BytesPerMegabyte = 1_000_000;

    private const int LongestMonth = 31;

    /// <summary>What the plan allows to be read from the database in a month.</summary>
    public int MonthlyReadMegabytes { get; set; } = 5_000;

    /// <summary>
    /// Read in one UTC day, for shared links and all else: from here on, shared links are refused too. A month of such days has to fit in
    /// <see cref="MonthlyReadMegabytes"/>; what is left is for the requests that are never refused.
    /// </summary>
    public int DailyReadMegabytes { get; set; } = 120;

    /// <summary>
    /// Read in one UTC day for one signed-in user, or for one address that opens shared links: from here on the
    /// reads of that caller alone are refused. What saves and deletes read counts too.
    /// </summary>
    public int CallerReadMegabytes { get; set; } = 30;

    /// <summary>
    /// The same, and from here on the user's saves are refused too, because each reads the recipe that it changes.
    /// Deletes never are. The largest request there is (<see cref="DatabaseCost.WholeAccount"/>) has to fit between
    /// this and <see cref="RefusePhotosMegabytes"/>, so that what one user reads and saves, however much is sent at
    /// once, does not reach the limits for everybody; and between <see cref="CallerReadMegabytes"/> and this, so
    /// that loading alone does not end the saves (<see cref="CallerTurns"/>).
    /// </summary>
    public int CallerSaveMegabytes { get; set; } = 55;

    /// <summary>
    /// Read in one UTC day to open shared links, by all visitors together: from here on shared links are refused.
    /// Their own part: it does not count for the next two. One address has to be refused before it has used this up
    /// for the others.
    /// </summary>
    public int SharedMegabytes { get; set; } = 40;

    /// <summary>From here on the users' own pictures are refused for the day.</summary>
    public int RefusePhotosMegabytes { get; set; } = 80;

    /// <summary>From here on recipe lists are refused for the day.</summary>
    public int RefuseListsMegabytes { get; set; } = 100;

    /// <summary>What the plan allows to be stored.</summary>
    public int StorageMegabytes { get; set; } = 1_000;

    /// <summary>How full the storage is, in percent, when the log starts to warn.</summary>
    public int StorageWarnPercent { get; set; } = 60;

    /// <summary>How long the public recipes stay in memory when nobody changes them.</summary>
    public int PublicRecipesHours { get; set; } = 12;

    /// <summary>How often, at most, links that nobody made can cause a read when no new link was made.</summary>
    public int UnknownLinksHours { get; set; } = 24;

    internal bool AllInRange =>
        MonthlyReadMegabytes is > 0 and <= 1_000_000
        && CallerReadMegabytes > 0 && CallerSaveMegabytes > 0 && SharedMegabytes > 0 && RefusePhotosMegabytes > 0 && RefuseListsMegabytes > 0 && DailyReadMegabytes > 0
        && StorageMegabytes is > 0 and <= 1_000_000
        && StorageWarnPercent is > 0 and <= 100
        && PublicRecipesHours is > 0 and <= 24
        && UnknownLinksHours is > 0 and <= 168;

    /// <summary>A caller's saves last, and with room for what is still running.</summary>
    internal bool OneCallerEndsFirst =>
        (CallerReadMegabytes * BytesPerMegabyte) + DatabaseCost.WholeAccount < CallerSaveMegabytes * BytesPerMegabyte
        && (CallerSaveMegabytes * BytesPerMegabyte) + DatabaseCost.WholeAccount < RefusePhotosMegabytes * BytesPerMegabyte;

    /// <summary>With room for one more recipe, which is what opening a link reads.</summary>
    internal bool OneAddressEndsFirst =>
        (CallerReadMegabytes * BytesPerMegabyte) + DatabaseCost.OneRecipe < SharedMegabytes * BytesPerMegabyte
        && SharedMegabytes <= DailyReadMegabytes;

    /// <summary>Pictures first, because the app is of use without them.</summary>
    internal bool InOrder =>
        RefusePhotosMegabytes <= RefuseListsMegabytes && RefuseListsMegabytes <= DailyReadMegabytes;

    /// <summary>The most that a day reads: lists may go on after the shared links have used up theirs.</summary>
    internal bool FitsInTheMonth =>
        Math.Max(DailyReadMegabytes, (long)RefuseListsMegabytes + SharedMegabytes) * LongestMonth <= MonthlyReadMegabytes;
}
