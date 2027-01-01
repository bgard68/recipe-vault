using System.Globalization;
using Microsoft.Extensions.Configuration;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Reads <see cref="BackupOptions"/> without the configuration binder, which throws for a number that is none, with the
/// value in its text, and would do so in whichever request is the first to need the backups.
/// </summary>
internal static class BackupOptionsReader
{
    /// <summary>Outside every allowed range, so what needs the setting refuses it instead of going by the default.</summary>
    private const int Unusable = 0;

    /// <param name="notNumbers">The full names of the settings that have to be a whole number and are not.</param>
    public static BackupOptions Read(IConfiguration configuration, out IReadOnlyList<string> notNumbers)
    {
        var section = configuration.GetSection(BackupOptions.SectionName);
        var wrong = new List<string>();
        var defaults = new BackupOptions();
        var options = new BackupOptions
        {
            PublicKey = section[nameof(BackupOptions.PublicKey)] ?? defaults.PublicKey,
            Folder = section[nameof(BackupOptions.Folder)] ?? defaults.Folder,
            DiskRoot = section[nameof(BackupOptions.DiskRoot)] ?? defaults.DiskRoot,
            Keep = Number(nameof(BackupOptions.Keep), defaults.Keep),
            MaxAgeDays = Number(nameof(BackupOptions.MaxAgeDays), defaults.MaxAgeDays),
            MaxTotalMegabytes = Number(nameof(BackupOptions.MaxTotalMegabytes), defaults.MaxTotalMegabytes),
            WeeklyAboveMegabytes = Number(nameof(BackupOptions.WeeklyAboveMegabytes), defaults.WeeklyAboveMegabytes),
        };
        notNumbers = wrong;
        return options;

        int Number(string name, int whenMissing)
        {
            if (section[name] is not { } text)
            {
                return whenMissing;
            }

            if (int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var number))
            {
                return number;
            }

            wrong.Add($"{BackupOptions.SectionName}:{name}");
            return Unusable;
        }
    }
}
