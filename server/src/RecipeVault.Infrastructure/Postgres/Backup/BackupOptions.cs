namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>Bound from the "Backup" configuration section. Nothing in it is a secret.</summary>
public sealed class BackupOptions
{
    public const string SectionName = "Backup";

    /// <summary>
    /// The public key that <c>RecipeVault.Restore new-key</c> prints. Without one there are no backups, and
    /// the health page says so.
    /// </summary>
    public string PublicKey { get; set; } = "";

    /// <summary>Where the backups go: a folder under the app's lasting disk (<see cref="BackupDisk"/>), made when it is missing.</summary>
    public string Folder { get; set; } = "recipevault-backups";

    /// <summary>The lasting disk when the app does not run on App Service. There, this is not looked at.</summary>
    public string DiskRoot { get; set; } = "";

    /// <summary>
    /// How many newer ones can push out an old one. As many as there are days in <see cref="MaxAgeDays"/>, with at most
    /// one a day, so that as set here only age and <see cref="MaxTotalMegabytes"/> end a backup.
    /// </summary>
    public int Keep { get; set; } = 30;

    /// <summary>
    /// The most days a backup is kept, for the privacy page, which says how long deleted data can stay in one.
    /// Only the newest is kept for longer, when no newer one can be made.
    /// </summary>
    public int MaxAgeDays { get; set; } = 30;

    /// <summary>
    /// For all backups together, and for one. While one is made there can be up to twice this much, because
    /// old ones go only after the new one is in place. They can stay above it while an old one is kept because the
    /// newest is much smaller, until that one is too old.
    /// </summary>
    public int MaxTotalMegabytes { get; set; } = 300;

    /// <summary>Above this much stored text and pictures a backup is made once a week, for the database's monthly traffic.</summary>
    public int WeeklyAboveMegabytes { get; set; } = 60;
}
