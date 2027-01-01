using Microsoft.Extensions.Logging;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Deletes the backups that have reached their greatest age, for the promise that deleted data does not stay
/// in them for longer. It only looks at the disk: no database, and no key, so it also works while backups
/// fail or are turned off. Two at once do no harm, because each only deletes what the other may too.
/// </summary>
internal sealed class BackupSweep(
    BackupOptions options, string diskRoot, TimeProvider clock, BackupStatus status, ILogger<BackupSweep> logger)
{
    /// <summary>More than a week, which is how far apart the backups of a large database are.</summary>
    public const int MinAgeDays = 8;

    public const int MaxAgeDays = 365;

    private readonly BackupReporter _reporter = new(options, status);
    private readonly BackupRemoval _removal = new(logger);

    /// <summary>Returns the newest backup, which always stays, or null when there is none.</summary>
    /// <exception cref="BackupException">Settings: the folder or the age cannot be used, and nothing was deleted.</exception>
    public async Task<BackupHeader?> RunAsync(CancellationToken cancellationToken)
    {
        if (options.MaxAgeDays is < MinAgeDays or > MaxAgeDays)
        {
            throw new BackupException(BackupProblem.Settings, "Backup:MaxAgeDays has to be 8 to 365.");
        }

        var path = BackupDisk.Resolve(diskRoot, options.Folder);
        BackupDisk.RefuseLinks(diskRoot, path);
        if (!Directory.Exists(path))
        {
            return null;
        }

        var now = clock.GetUtcNow();
        var folder = new BackupFolder(diskRoot, path);
        var listing = await folder.ListAsync(now, cancellationToken);
        foreach (var unopened in listing.Unopened)
        {
            logger.LogWarning("A file in the backup folder could not be opened ({Cause})", unopened.Cause);
        }

        var madeBefore = BackupRetention.TooOldBefore(now, options.MaxAgeDays);
        var tooOld = BackupRetention.TooOld(listing.Backups, madeBefore);
        var old = tooOld.Select(backup => backup.Path)

            // A damaged one can still hold most of what was in it. All that is known of its age is the file's own date.
            .Concat(listing.Unreadable.Where(file => BackupFolder.IsFromBefore(file, madeBefore)))

            // One that cannot be opened may be a good one, so it goes only when another good one is there.
            .Concat(listing.Unopened.Select(file => file.Path)
                .Where(file => listing.Newest is not null && BackupFolder.IsFromBefore(file, madeBefore)))
            .Concat(folder.StalePartials(now));
        Delete([.. old]);
        await _reporter.LookedAsync(path, [.. listing.Backups.Except(tooOld)], now, cancellationToken);
        return listing.Newest?.Header;
    }

    private void Delete(IReadOnlyList<string> files)
    {
        var deleted = files.Count - _removal.Delete(files).Count;
        if (deleted > 0)
        {
            logger.LogInformation("{Count} files in the backup folder were too old and are deleted", deleted);
        }
    }
}
