using System.Globalization;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>What the health page may say about the backups: one of the words below and some times.</summary>
/// <param name="CheckedAt">When the last good one was last found to hold everything there is.</param>
/// <param name="FullCopyUntil">With <see cref="Smaller"/>: when age deletes the last one the newest cannot stand in for.</param>
public sealed record BackupReport(
    string Outcome, DateTimeOffset? LastGoodAt = null, DateTimeOffset? CheckedAt = null, DateTimeOffset? FullCopyUntil = null)
{
    /// <summary>No key is set, or the database is not PostgreSQL, so none are made.</summary>
    public const string Off = "off";

    /// <summary>Nobody has used the app since it started, or the first one is not done.</summary>
    public const string Pending = "pending";

    public const string Ok = "ok";

    /// <summary>The newest holds less than half of an older one, which is therefore kept. Did recipes get lost?</summary>
    public const string Smaller = "smaller";

    /// <summary>They take more room than they should, and none of them can go.</summary>
    public const string OverLimit = "over-limit";

    /// <summary>The last try failed. The log says with what.</summary>
    public const string Failed = "failed";

    /// <summary>
    /// In one line, for a response header that anybody can read: <c>ok; age-hours=12; checked-hours-ago=3</c>, or
    /// the word alone when there is no good backup. How large it is, is only in the log. With <see cref="Smaller"/>,
    /// and only then, <c>; full-copy-days-left=9</c> follows. An alert reads all this, so the wording is fixed.
    /// </summary>
    public string ToHeader(DateTimeOffset now) =>
        LastGoodAt is { } madeAt
            ? string.Create(
                CultureInfo.InvariantCulture,
                $"{Outcome}; age-hours={Hours(now - madeAt)}; checked-hours-ago={Hours(now - (CheckedAt ?? madeAt))}{FullCopy(now)}")
            : Outcome;

    /// <summary>Not below 0, which a clock that was set back would give.</summary>
    private static long Hours(TimeSpan age) => Math.Max(0, (long)age.TotalHours);

    private string FullCopy(DateTimeOffset now) =>
        Outcome == Smaller && FullCopyUntil is { } until
            ? string.Create(CultureInfo.InvariantCulture, $"; full-copy-days-left={Math.Clamp((long)(until - now).TotalDays, 0, 999)}")
            : "";
}

/// <summary>The latest <see cref="BackupReport"/>, in memory, so asking for it reads neither the disk nor the database.</summary>
public sealed class BackupStatus
{
    private volatile BackupReport _current;

    internal BackupStatus(string outcome) => _current = new BackupReport(outcome);

    public BackupReport Current => _current;

    /// <summary>For an app that makes no backups.</summary>
    public static BackupStatus Off() => new(BackupReport.Off);

    internal void Set(BackupReport report) => _current = report;

    /// <summary>Does nothing when somebody else has reported since <paramref name="before"/> was read.</summary>
    internal void Replace(BackupReport before, BackupReport report) => Interlocked.CompareExchange(ref _current, report, before);

    internal void SetFailed() => _current = _current with { Outcome = BackupReport.Failed };
}
