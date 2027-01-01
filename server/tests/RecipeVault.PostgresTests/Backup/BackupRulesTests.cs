using System.Security.Cryptography;
using Microsoft.Extensions.Configuration;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>Which backups are kept, when one is due, where they may be and which key is taken. Needs no database.</summary>
public sealed class BackupRulesTests
{
    private const long Megabyte = 1024 * 1024;

    private static readonly DateTimeOffset Start = new(2027, 1, 1, 12, 0, 0, TimeSpan.Zero);

    private static readonly string Root = OperatingSystem.IsWindows() ? @"C:\home" : "/home";

    /// <summary>One backup a day, the last one the newest: each "documents" or "documents/megabytes".</summary>
    private static List<StoredBackup> Days(params string[] sizes) =>
        [.. sizes.Select((size, day) =>
        {
            var parts = size.Split('/');
            var megabytes = parts.Length > 1 ? long.Parse(parts[1]) : 1;
            return new StoredBackup(
                $"day-{day}",
                new BackupHeader(Start.AddDays(day), long.Parse(parts[0]), megabytes * Megabyte, $"{day}", "key"),
                megabytes * Megabyte);
        }).Reverse()];

    private static string Deleted(int keep, int maxMegabytes, params string[] sizes) =>
        string.Join(' ', BackupRetention.ToDelete(Days(sizes), keep, maxMegabytes * Megabyte).Select(backup => backup.Path));

    [Fact]
    public void Seven_are_kept_and_the_oldest_goes()
    {
        Assert.Equal("", Deleted(7, 100, "10", "10", "10", "10", "10", "10", "10"));
        Assert.Equal("day-0", Deleted(7, 100, "10", "11", "12", "13", "14", "15", "16", "17"));
    }

    [Fact]
    public void Over_the_size_limit_the_oldest_go_until_it_fits_but_never_the_newest()
    {
        Assert.Equal("day-0 day-1", Deleted(7, 100, "10/40", "10/40", "10/40", "10/40"));
        Assert.Equal("day-0", Deleted(7, 10, "10/40", "10/40"));
        Assert.Equal("", Deleted(7, 10, "10/40"));
    }

    [Theory]
    [InlineData("0/0")]
    [InlineData("4/40")]
    [InlineData("10/19")]
    public void However_many_empty_or_much_smaller_ones_come_they_push_out_only_each_other(string small)
    {
        string[] days = ["10/40", "10/40", .. Enumerable.Repeat(small, 9)];

        Assert.Equal("day-2 day-3", Deleted(7, 1000, days));
        Assert.DoesNotContain("day-1", Deleted(7, 50, days).Split(' '));
        Assert.NotNull(BackupRetention.NewestFullCopy(Days(days)));
    }

    /// <summary>However many in between could, and whichever rule asks. Those in between go.</summary>
    [Theory]
    [InlineData(7, 1000, "day-1", "10 6 6 6 6 6 6 6 4")]
    [InlineData(7, 18, "day-1", "10/10 6/6 4/4")]
    [InlineData(1, 1000, "day-1", "10 6 4")]
    public void One_that_the_newest_cannot_stand_in_for_stays(int keep, int maxMegabytes, string deleted, string days) =>
        Assert.Equal(deleted, Deleted(keep, maxMegabytes, days.Split(' ')));

    [Fact]
    public void Half_is_not_much_smaller()
    {
        Assert.Null(BackupRetention.NewestFullCopy(Days("10/40", "5/20")));
        Assert.Null(BackupRetention.NewestFullCopy(Days("0/0", "0/0", "1/1")));
        Assert.NotNull(BackupRetention.NewestFullCopy(Days("3/1", "1/1")));
    }

    [Theory]
    [InlineData(1, 0, false)]
    [InlineData(1, 11, false)]
    [InlineData(1, 12, true)]
    [InlineData(1, -30, true)]
    [InlineData(61, 24, false)]
    [InlineData(61, 24 * 7 - 1, false)]
    [InlineData(61, 24 * 7, true)]
    [InlineData(61, -24 * 30, true)]
    public void One_is_due_on_the_next_day_or_after_a_week_when_there_is_much(int megabytes, int hoursLater, bool isDue)
    {
        var newest = Days($"1/{megabytes}")[0].Header;

        Assert.Equal(isDue, BackupSchedule.IsDue(newest, "key", Start.AddHours(hoursLater), 60 * Megabyte));
        Assert.True(BackupSchedule.IsDue(newest, "a new key", Start, 60 * Megabyte));
        Assert.True(BackupSchedule.IsDue(null, "key", Start, 60 * Megabyte));
    }

    [Theory]
    [InlineData("recipevault-backups")]
    [InlineData("data/backups")]
    [InlineData(@"data\backups")]
    public void A_folder_below_the_disk_is_taken(string folder) =>
        Assert.Equal(Path.Combine([Root, .. folder.Split('/', '\\')]), BackupDisk.Resolve(Root, folder));

    [Theory]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData(".")]
    [InlineData("..")]
    [InlineData("../other")]
    [InlineData("a/../../other")]
    [InlineData(@"a\..\..\other")]
    [InlineData("a/./b")]
    [InlineData("a//b")]
    [InlineData("/etc")]
    [InlineData(@"C:\Windows")]
    [InlineData("C:other")]
    [InlineData(@"\\server\share")]
    [InlineData(".. /other")]
    [InlineData("a\0b")]
    [InlineData("a\r\nb")]
    [InlineData("site/wwwroot")]
    [InlineData("Site")]
    [InlineData("LogFiles/x")]
    public void A_folder_that_leads_elsewhere_or_belongs_to_the_platform_is_refused(string folder)
    {
        var refused = Assert.Throws<BackupException>(() => BackupDisk.Resolve(Root, folder));

        Assert.Equal(BackupProblem.Settings, refused.Problem);
    }

    [Theory]
    [InlineData("")]
    [InlineData("relative")]
    public void A_disk_that_is_not_known_is_refused(string root) =>
        Assert.Throws<BackupException>(() => BackupDisk.Resolve(root, "backups"));

    [Fact]
    public void On_App_Service_the_disk_is_the_platforms_whatever_the_setting_says()
    {
        var options = new BackupOptions { DiskRoot = "elsewhere" };
        var hosted = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { [AppServiceHost.SiteNameSetting] = "app", ["HOME"] = @"C:\home" }).Build();

        Assert.Equal(Root, BackupDisk.Root(hosted, options));
        Assert.Equal("elsewhere", BackupDisk.Root(new ConfigurationBuilder().Build(), options));
    }

    [Fact]
    public void A_folder_that_is_a_link_or_in_one_is_refused()
    {
        var disk = Directory.CreateTempSubdirectory("rv-links-").FullName;
        var elsewhere = Directory.CreateTempSubdirectory("rv-elsewhere-").FullName;
        try
        {
            var link = Path.Combine(disk, "link");
            MakeLink(link, elsewhere);

            BackupDisk.RefuseLinks(disk, Path.Combine(disk, "not", "there"));
            Assert.Throws<BackupException>(() => BackupDisk.RefuseLinks(disk, link));
            Assert.Throws<BackupException>(() => BackupDisk.RefuseLinks(disk, Path.Combine(link, "backups")));
            Directory.Delete(link);
        }
        finally
        {
            Directory.Delete(disk, recursive: true);
            Directory.Delete(elsewhere, recursive: true);
        }
    }

    [Theory]
    [InlineData("100 90 80 10", 2)]
    [InlineData("100 15 10", 0)]
    [InlineData("100 0", 0)]
    [InlineData("100 60", null)]
    [InlineData("100", null)]
    public void Of_the_full_copies_the_youngest_counts(string days, int? dayOfIt) =>
        Assert.Equal(
            dayOfIt is { } day ? Start.AddDays(day) : null,
            BackupRetention.NewestFullCopy(Days(days.Split(' ')))?.Header.CreatedAt);

    [Fact]
    public void The_report_is_one_line_with_a_word_and_two_ages_and_no_size()
    {
        var good = new BackupReport(BackupReport.Failed, Start, Start.AddHours(30));

        Assert.Equal("failed; age-hours=49; checked-hours-ago=19", good.ToHeader(Start.AddHours(49.9)));
        Assert.Equal("off", BackupStatus.Off().Current.ToHeader(Start));
        var full = good with { FullCopyUntil = Start.AddDays(10) };
        Assert.DoesNotContain("full-copy", full.ToHeader(Start), StringComparison.Ordinal);
        var smaller = full with { Outcome = BackupReport.Smaller, CheckedAt = Start };
        Assert.Equal("smaller; age-hours=12; checked-hours-ago=12; full-copy-days-left=9", smaller.ToHeader(Start.AddHours(12)));
        Assert.EndsWith("; full-copy-days-left=0", smaller.ToHeader(Start.AddDays(15)), StringComparison.Ordinal);
        Assert.EndsWith("; full-copy-days-left=999", smaller.ToHeader(Start.AddYears(-5)), StringComparison.Ordinal);
        Assert.Equal("ok; age-hours=0; checked-hours-ago=0", (good with { Outcome = BackupReport.Ok }).ToHeader(Start.AddDays(-2)));
        Assert.Equal("failed", new BackupReport(BackupReport.Failed).ToHeader(Start));
    }

    [Fact]
    public void The_public_key_is_taken_as_one_line_or_as_pem()
    {
        using var line = BackupPublicKey.Parse(" " + BackupPublicKey.Export(TestKeys.Private) + "\n");
        using var pem = BackupPublicKey.Parse(TestKeys.Private.ExportSubjectPublicKeyInfoPem());

        Assert.Equal(BackupPublicKey.IdOf(TestKeys.Private), line.Id);
        Assert.Equal(line.Id, pem.Id);
    }

    [Fact]
    public void Anything_else_is_refused_without_repeating_it()
    {
        using var small = RSA.Create(2048);
        using var curve = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        string[] unusable =
        [
            "not a key",
            "AAAA",
            BackupPublicKey.Export(small),
            BackupPublicKey.Export(TestKeys.Private) + "AAAA",
            TestKeys.Private.ExportPkcs8PrivateKeyPem(),
            Convert.ToBase64String(TestKeys.Private.ExportPkcs8PrivateKey()),
            curve.ExportSubjectPublicKeyInfoPem(),
        ];

        foreach (var text in unusable)
        {
            var refused = Assert.Throws<BackupException>(() => BackupPublicKey.Parse(text));
            Assert.Equal(BackupProblem.Settings, refused.Problem);
            Assert.DoesNotContain(text, refused.ToString(), StringComparison.Ordinal);
        }
    }

    /// <summary>On Windows a junction, which needs no special right; a symbolic link does.</summary>
    internal static void MakeLink(string link, string target)
    {
        if (!OperatingSystem.IsWindows())
        {
            Directory.CreateSymbolicLink(link, target);
            return;
        }

        using var made = System.Diagnostics.Process.Start(
            new System.Diagnostics.ProcessStartInfo("cmd.exe", ["/c", "mklink", "/J", link, target]) { RedirectStandardOutput = true })!;
        made.WaitForExit();
        Assert.Equal(0, made.ExitCode);
    }
}
