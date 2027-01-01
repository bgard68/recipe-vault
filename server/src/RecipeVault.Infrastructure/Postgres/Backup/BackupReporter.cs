namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// The one place that turns the backups on the disk into what the health page says, for a run and for a sweep
/// alike. So it says the same after a restart as before it. Looks at the disk only.
/// </summary>
internal sealed class BackupReporter(BackupOptions options, BackupStatus status)
{
    /// <summary>
    /// After somebody only looked. That is no proof that backups work, so "failed" stays, and a try that the disk
    /// remembers as failed, from before the app was started, is told too.
    /// </summary>
    /// <param name="newestFirst">Those that are kept.</param>
    public async Task LookedAsync(
        string folder, IReadOnlyList<StoredBackup> newestFirst, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var before = status.Current;
        var lastTry = await new BackupAttempts(folder).LastAsync(now, cancellationToken);
        if (before.Outcome == BackupReport.Off || lastTry == LastTry.MayBeRunning)
        {
            return;
        }

        var hasFailed = before.Outcome == BackupReport.Failed || lastTry == LastTry.Failed;
        var report = newestFirst.Count > 0 ? Describe(newestFirst, before, checkedAt: null) : before;

        // Not when a run has reported meanwhile: that knows more than what was seen here.
        status.Replace(before, hasFailed ? report with { Outcome = BackupReport.Failed } : report);
    }

    /// <summary>After a run that found or made everything in order.</summary>
    /// <param name="checkedAt">When the newest was found to hold all there is.</param>
    public void Succeeded(IReadOnlyList<StoredBackup> newestFirst, DateTimeOffset checkedAt) =>
        status.Set(Describe(newestFirst, status.Current, checkedAt));

    private BackupReport Describe(IReadOnlyList<StoredBackup> newestFirst, BackupReport before, DateTimeOffset? checkedAt)
    {
        var newest = newestFirst[0].Header;
        var fullCopy = BackupRetention.NewestFullCopy(newestFirst)?.Header;
        var outcome = fullCopy is not null ? BackupReport.Smaller
            : BackupRetention.TotalBytes(newestFirst) > options.MaxTotalMegabytes * BackupSettings.Megabyte ? BackupReport.OverLimit
            : BackupReport.Ok;

        // What is known of the same backup from before is not forgotten.
        var known = before.LastGoodAt == newest.CreatedAt && before.CheckedAt is { } last ? last : newest.CreatedAt;
        return new BackupReport(
            outcome,
            newest.CreatedAt,
            checkedAt > known ? checkedAt : known,
            fullCopy is null ? null : BackupRetention.GoesForItsAgeAt(fullCopy, options.MaxAgeDays));
    }
}
