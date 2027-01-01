using Microsoft.Extensions.Logging;
using Npgsql;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Looks whether a backup is due, makes it if so, and tidies up. Called by <see cref="BackupTrigger"/>, which
/// also deals with its failures.
/// </summary>
/// <param name="create">As for <see cref="BackupFolder"/>.</param>
internal sealed class BackupRun(
    BackupOptions options,
    string diskRoot,
    NpgsqlDataSource source,
    PostgresPurge purge,
    BackupSweep sweep,
    TimeProvider clock,
    BackupStatus status,
    ILogger<BackupRun> logger,
    Func<string, Stream>? create = null)
{
    /// <summary>Of expired documents, before the backup. What is left after so many is in it, with its time.</summary>
    private const int MaxPurgeLots = 50;

    private static readonly TimeSpan WhileSomebodyElseMakesIt = TimeSpan.FromHours(1);

    private readonly BackupReporter _reporter = new(options, status);
    private readonly BackupRemoval _removal = new(logger);

    /// <summary>Returns when to look again.</summary>
    /// <param name="cancellationToken">Stops it, for whatever reason.</param>
    /// <param name="stopping">The app is stopping. What ends because of that does not count as a failed try.</param>
    public async Task<DateTimeOffset> RunAsync(CancellationToken cancellationToken, CancellationToken stopping = default)
    {
        var now = clock.GetUtcNow();

        // First, so that old backups go also while new ones cannot be made.
        await sweep.RunAsync(cancellationToken);
        using var settings = BackupSettings.From(options, diskRoot, create);
        settings.Folder.Prepare();
        var listing = await ListAsync(settings, now, cancellationToken);
        if (!IsDue(listing, settings, now))
        {
            return NotDue(listing, now);
        }

        await using var connection = await source.OpenConnectionAsync(cancellationToken);
        await using var taken = await BackupLock.TryTakeAsync(connection, cancellationToken);
        if (taken is null)
        {
            return now + WhileSomebodyElseMakesIt;
        }

        // Again, now that nobody else can be making one: somebody may just have finished.
        listing = await ListAsync(settings, now, cancellationToken);
        if (!IsDue(listing, settings, now))
        {
            return NotDue(listing, now);
        }

        var attempts = new BackupAttempts(settings.FolderPath);
        if (await attempts.NextTryAsync(now, cancellationToken) is { } nextTry && nextTry > now)
        {
            status.SetFailed();
            return nextTry;
        }

        var triesBefore = await attempts.BeginAsync(now, cancellationToken);
        StoredBackup? made;
        try
        {
            made = await PurgeAndMakeAsync(connection, settings, listing, now, cancellationToken);
        }
        catch when (stopping.IsCancellationRequested)
        {
            await attempts.TakeBackAsync(triesBefore);
            throw;
        }

        attempts.Succeeded();
        if (made is null)
        {
            _reporter.Succeeded(listing.Backups, now);
        }
        else
        {
            TidyUp(made, listing, settings, now);
        }

        return BackupSchedule.NextDay(now);
    }

    /// <summary>Null when the newest holds all there is, and is young enough to go on standing for it.</summary>
    private async Task<StoredBackup?> PurgeAndMakeAsync(
        NpgsqlConnection connection, BackupSettings settings, BackupListing listing, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await purge.RunAsync(MaxPurgeLots, cancellationToken);
        var unlessSameAs = listing.Newest is { } newest && !BackupSchedule.HasToBeRenewed(newest.Header, now, options.MaxAgeDays)
            ? newest.Header
            : null;
        return await BackupMaker.MakeAsync(connection, settings, unlessSameAs, now, cancellationToken);
    }

    /// <summary>The newest is as young as it has to be, whoever made it.</summary>
    private DateTimeOffset NotDue(BackupListing listing, DateTimeOffset now)
    {
        _reporter.Succeeded(listing.Backups, listing.Newest!.Header.CreatedAt);
        return BackupSchedule.NextDay(now);
    }

    private bool IsDue(BackupListing listing, BackupSettings settings, DateTimeOffset now) =>
        BackupSchedule.IsDue(listing.Newest?.Header, settings.Key.Id, now, settings.WeeklyAboveBytes)
        || (listing.Newest is { } newest && BackupSchedule.HasToBeRenewed(newest.Header, now, options.MaxAgeDays));

    private async Task<BackupListing> ListAsync(BackupSettings settings, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var listing = await settings.Folder.ListAsync(now, cancellationToken);
        if (listing.Unreadable.Count > 0)
        {
            logger.LogWarning("{Count} files in the backup folder are not backups, or are damaged", listing.Unreadable.Count);
        }

        if (listing.FromLater > 0)
        {
            logger.LogWarning("{Count} backups say they were made later than now. Is the clock right?", listing.FromLater);
        }

        return listing;
    }

    private void TidyUp(StoredBackup made, BackupListing before, BackupSettings settings, DateTimeOffset now)
    {
        List<StoredBackup> all = [made, .. before.Backups];
        _reporter.Succeeded(all, now);
        logger.LogInformation(
            "Backup made and checked: {Documents} documents, {Bytes} bytes in the file", made.Header.Documents, made.FileBytes);
        if (BackupRetention.NewestFullCopy(all) is not null)
        {
            logger.LogWarning(
                "The new backup is much smaller than an older one, which is kept until it is too old. Did recipes get lost?");
        }

        // The one that was the newest until now may have been kept for that alone.
        IReadOnlyList<StoredBackup> tooOld = BackupRetention.TooOld(all, BackupRetention.TooOldBefore(now, options.MaxAgeDays));
        List<StoredBackup> young = [.. all.Except(tooOld)];
        List<StoredBackup> old = [.. tooOld, .. BackupRetention.ToDelete(young, settings.Keep, settings.MaxTotalBytes)];

        // One that cannot be deleted does not make the new backup a bad one. It is still there, so it is reported as such.
        var left = _removal.Delete(old.Select(backup => backup.Path));
        List<StoredBackup> kept = [.. all.Where(backup => !old.Contains(backup) || left.Contains(backup.Path))];
        _reporter.Succeeded(kept, now);
        if (BackupRetention.TotalBytes(kept) > settings.MaxTotalBytes)
        {
            logger.LogWarning(
                "The backups take {Bytes} bytes, which is more than Backup:MaxTotalMegabytes, and none of them can go yet",
                BackupRetention.TotalBytes(kept));
        }
    }
}
