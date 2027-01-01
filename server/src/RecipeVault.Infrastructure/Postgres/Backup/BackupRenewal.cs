using System.Globalization;
using Microsoft.Extensions.Logging;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Has the newest backup followed by a new one before it is too old, though nobody uses the database. Without
/// it, what a user deleted just before a long quiet time would stay in that backup until somebody came back. This
/// is the one thing of the backups that wakes a sleeping database: about once in four weeks, and while the new
/// backup fails at most once a day (UTC).
/// </summary>
internal sealed class BackupRenewal(
    BackupOptions options, string diskRoot, BackupTrigger trigger, TimeProvider clock, ILogger<BackupRenewal> logger)
{
    /// <summary>A file named so and with the day says that the database was woken on that day.</summary>
    public const string MarkerStart = "woken-";

    /// <summary>
    /// Sets a backup off if <paramref name="newest"/> needs to be followed, and returns when to ask again. Looks
    /// only at the disk until it is sure that the database has to be woken.
    /// </summary>
    public async Task<DateTimeOffset> SetOffIfDueAsync(BackupHeader? newest, CancellationToken cancellationToken)
    {
        var now = clock.GetUtcNow();
        var tomorrow = BackupSchedule.NextDay(now);
        if (newest is null || !BackupSchedule.HasToBeRenewed(newest, now, options.MaxAgeDays))
        {
            return tomorrow;
        }

        // The run would find this out too, but only after it had woken the database.
        var folder = BackupDisk.Resolve(diskRoot, options.Folder);
        if (await new BackupAttempts(folder).NextTryAsync(now, cancellationToken) is { } nextTry && nextTry > now)
        {
            return nextTry < tomorrow ? nextTry : tomorrow;
        }

        var marker = Path.Combine(folder, MarkerStart + now.UtcDateTime.ToString("yyyyMMdd", CultureInfo.InvariantCulture));
        if (IsFirst(marker))
        {
            logger.LogInformation("The newest backup is nearly too old, so a new one is made although nobody used the database");
            trigger.AfterUse();
            new BackupRemoval(logger).Delete(Directory.GetFiles(folder, MarkerStart + "*").Where(file => file != marker));
        }

        return tomorrow;
    }

    /// <summary>
    /// On the disk, because the app starts many times a day, and in one step, because two instances may ask at
    /// once. Written before the database is woken, so a try that fails, or stops the app, counts too.
    /// </summary>
    private static bool IsFirst(string marker)
    {
        try
        {
            using var created = BackupFolder.CreateFile(marker);
            return true;
        }
        catch (IOException) when (File.Exists(marker))
        {
            // That is the answer: it was woken today.
            return false;
        }
    }
}
