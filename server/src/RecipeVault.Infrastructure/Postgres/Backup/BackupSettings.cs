namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary><see cref="BackupOptions"/>, checked and ready to use.</summary>
internal sealed record BackupSettings(
    string FolderPath, BackupFolder Folder, BackupPublicKey Key, int Keep, long MaxTotalBytes, long WeeklyAboveBytes) : IDisposable
{
    public const long Megabyte = 1024 * 1024;

    /// <exception cref="BackupException">Settings: one of them cannot be used.</exception>
    public static BackupSettings From(BackupOptions options, string diskRoot, Func<string, Stream>? create = null)
    {
        if (options.Keep is < 1 or > 100
            || options.MaxTotalMegabytes is < 1 or > 100_000
            || options.WeeklyAboveMegabytes is < 1 or > 100_000)
        {
            throw new BackupException(
                BackupProblem.Settings,
                "Backup:Keep has to be 1 to 100, and Backup:MaxTotalMegabytes and Backup:WeeklyAboveMegabytes 1 to 100000.");
        }

        var path = BackupDisk.Resolve(diskRoot, options.Folder);
        return new BackupSettings(
            path,
            new BackupFolder(diskRoot, path, create),
            BackupPublicKey.Parse(options.PublicKey),
            options.Keep,
            options.MaxTotalMegabytes * Megabyte,
            options.WeeklyAboveMegabytes * Megabyte);
    }

    public void Dispose() => Key.Dispose();
}
