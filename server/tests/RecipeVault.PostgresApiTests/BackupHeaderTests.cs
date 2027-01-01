using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Xunit;
using Xunit.Abstractions;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// <c>X-Backup</c> on the health endpoint, which an alert reads and anybody can. Each test holds it to its whole
/// text, so neither a size nor a path, a file's name or a setting can be in it.
/// </summary>
public sealed class BackupHeaderTests(ITestOutputHelper output) : IDisposable
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(60);

    private readonly string _disk = Directory.CreateTempSubdirectory("SECRET-disk-").FullName;

    public void Dispose() => Directory.Delete(_disk, recursive: true);

    /// <summary>Written down too: the alert, .github/workflows/backup-alert.yml, can then be tried with the real text.</summary>
    private async Task<string> HeaderAsync(PostgresApi api)
    {
        using var health = await api.SendAsync("GET", "/api/health");
        var header = Assert.Single(health.Headers.GetValues("X-Backup"));
        output.WriteLine($"X-Backup: {header}");
        return header;
    }

    /// <summary>The header once the first backup, which the app's start sets off, is done or has failed.</summary>
    private async Task<string> AfterTheFirstAsync(PostgresApi api)
    {
        var deadline = DateTime.UtcNow + Patience;
        while (true)
        {
            var header = await HeaderAsync(api);
            if (header != "pending")
            {
                return header;
            }

            Assert.True(DateTime.UtcNow < deadline, "No backup was made, and none failed.");
            await Task.Delay(50);
        }
    }

    [Fact]
    public async Task After_a_real_backup_it_has_the_state_and_two_ages_and_nothing_else()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var pair = RSA.Create(3072);
        using var api = await PostgresApi.StartAsync(
            database,
            ("Backup:PublicKey", Convert.ToBase64String(pair.ExportSubjectPublicKeyInfo())),
            ("Backup:DiskRoot", _disk),
            ("Backup:Folder", "SECRET-folder"));

        Assert.Equal("ok; age-hours=0; checked-hours-ago=0", await AfterTheFirstAsync(api));

        Assert.Single(Directory.GetFiles(Path.Combine(_disk, "SECRET-folder"), "*.rvbackup"));
        api.AssertLogsTellNothing();
    }

    /// <summary>
    /// The one state with a part more. The app's clock cannot be moved here, so the full copy is made older
    /// instead: its date stands in the file as text, and only its first lines are read for this.
    /// </summary>
    [Fact]
    public async Task When_the_newest_is_much_smaller_it_says_how_long_the_full_copy_stays()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var pair = RSA.Create(3072);
        (string, string?)[] settings =
            [("Backup:PublicKey", Convert.ToBase64String(pair.ExportSubjectPublicKeyInfo())), ("Backup:DiskRoot", _disk), ("Backup:Folder", "SECRET-folder")];
        using (var api = await PostgresApi.StartAsync(database, ("Backup:PublicKey", "")))
        {
            await api.CreateAsync(PostgresApi.Alice);
        }

        using (var api = await PostgresApi.StartAsync(database, settings))
        {
            Assert.Equal("ok; age-hours=0; checked-hours-ago=0", await AfterTheFirstAsync(api));
        }

        var full = Assert.Single(Directory.GetFiles(Path.Combine(_disk, "SECRET-folder"), "*.rvbackup"));
        await MakeOlderAsync(full, days: 10);
        await database.RunAsync("DELETE FROM recipevault.documents");

        using var after = await PostgresApi.StartAsync(database, settings);
        var deadline = DateTime.UtcNow + Patience;
        string header;
        while (!(header = await HeaderAsync(after)).StartsWith("smaller", StringComparison.Ordinal))
        {
            // A backup that failed is not tried again for an hour, so there is nothing to wait for.
            Assert.False(header.StartsWith("failed", StringComparison.Ordinal), header);
            Assert.True(DateTime.UtcNow < deadline, header);
            await Task.Delay(50);
        }

        // 30 days, less the one that the sweep is early, less ten and a moment.
        Assert.Equal("smaller; age-hours=0; checked-hours-ago=0; full-copy-days-left=18", header);
        after.AssertLogsTellNothing();
    }

    private static async Task MakeOlderAsync(string file, int days)
    {
        const string Name = "\"CreatedAt\":\"";
        var bytes = await File.ReadAllBytesAsync(file);
        var at = bytes.AsSpan().IndexOf(Encoding.ASCII.GetBytes(Name)) + Name.Length;
        var date = DateOnly.ParseExact(Encoding.ASCII.GetString(bytes, at, 10), "yyyy-MM-dd", CultureInfo.InvariantCulture);
        Encoding.ASCII.GetBytes(date.AddDays(-days).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)).CopyTo(bytes, at);
        await File.WriteAllBytesAsync(file, bytes);
    }

    [Fact]
    public async Task Without_a_key_it_says_off()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await PostgresApi.StartAsync(database, ("Backup:PublicKey", ""), ("Backup:DiskRoot", _disk));

        Assert.Equal("off", await HeaderAsync(api));
    }

    /// <summary>The app starts and answers, and the alert hears of it: "failed" at the first use of the database.</summary>
    [Theory]
    [InlineData("Backup:Keep")]
    [InlineData("Backup:MaxAgeDays")]
    [InlineData("Backup:MaxTotalMegabytes")]
    [InlineData("Backup:WeeklyAboveMegabytes")]
    public async Task A_setting_that_is_no_number_fails_the_backups_and_not_the_app(string setting)
    {
        await using var database = await TestDatabase.CreateAsync();
        using var pair = RSA.Create(3072);
        using var api = await PostgresApi.StartAsync(
            database,
            ("Backup:PublicKey", Convert.ToBase64String(pair.ExportSubjectPublicKeyInfo())),
            ("Backup:DiskRoot", _disk),
            (setting, "SECRET-abc"));

        Assert.Equal("failed", await AfterTheFirstAsync(api));

        await api.CreateAsync(PostgresApi.Alice);
        api.AssertLogsTellNothing();
    }

    [Fact]
    public async Task When_it_fails_it_says_only_that()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await PostgresApi.StartAsync(database, ("Backup:PublicKey", "SECRET-not-a-key"), ("Backup:DiskRoot", _disk));

        Assert.Equal("failed", await AfterTheFirstAsync(api));
        api.AssertLogsTellNothing();
    }
}
