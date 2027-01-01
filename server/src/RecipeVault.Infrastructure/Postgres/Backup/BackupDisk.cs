using Microsoft.Extensions.Configuration;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>Finds the app's lasting disk, and the backup folder on it, which must not lead anywhere else.</summary>
internal static class BackupDisk
{
    /// <summary>What lasts on App Service for Linux. Not read from HOME, which a container may set to its user's own folder.</summary>
    private const string LinuxAppServiceDisk = "/home";

    /// <summary>The app's package, which is read-only and could be served, and the platform's own folders.</summary>
    private static readonly string[] NotForBackups = ["site", "LogFiles", "ASP.NET"];

    public static string Root(IConfiguration configuration, BackupOptions options)
    {
        if (!AppServiceHost.IsHosted(configuration))
        {
            return options.DiskRoot;
        }

        return OperatingSystem.IsWindows() ? configuration["HOME"] ?? "" : LinuxAppServiceDisk;
    }

    /// <summary>The full path of <paramref name="folder"/>, which is below <paramref name="root"/>.</summary>
    /// <exception cref="BackupException">It is not, or one of the two cannot be used.</exception>
    public static string Resolve(string root, string folder)
    {
        if (string.IsNullOrWhiteSpace(root) || !Path.IsPathFullyQualified(root))
        {
            throw Refused("The lasting disk for backups is not known. Off App Service, set Backup:DiskRoot to a full path.");
        }

        // Both separators on every system, so that a setting means the same wherever it is tried out.
        var parts = (folder ?? "").Split('/', '\\');
        if (parts.Any(part => part.Length == 0 || part != part.Trim() || part.EndsWith('.') || part.Any(IsUnsafe)))
        {
            throw Refused("Backup:Folder has to be a folder below the lasting disk, such as recipevault-backups.");
        }

        if (NotForBackups.Contains(parts[0], StringComparer.OrdinalIgnoreCase))
        {
            throw Refused("Backup:Folder must not be in a folder that belongs to App Service, such as site.");
        }

        var full = Path.GetFullPath(Path.Combine([root, .. parts]));
        var relative = Path.GetRelativePath(Path.GetFullPath(root), full);
        if (relative != Path.Combine(parts))
        {
            throw Refused("Backup:Folder leads out of the lasting disk.");
        }

        return full;
    }

    /// <summary>Refuses a folder that is, or is in, a link: it can lead out of the disk whatever its name says.</summary>
    public static void RefuseLinks(string root, string full)
    {
        var rootPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root));
        for (var folder = new DirectoryInfo(full);
             folder is not null && Path.TrimEndingDirectorySeparator(folder.FullName).Length > rootPath.Length;
             folder = folder.Parent)
        {
            if (folder.LinkTarget is not null)
            {
                throw Refused("Backup:Folder is, or is in, a link to another folder.");
            }
        }
    }

    private static bool IsUnsafe(char character) => char.IsControl(character) || character is ':' or '*' or '?' or '"' or '<' or '>' or '|';

    private static BackupException Refused(string message) => new(BackupProblem.Settings, message);
}
