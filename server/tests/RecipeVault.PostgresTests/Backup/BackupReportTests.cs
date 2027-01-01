using System.Security.Cryptography;
using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;
using Xunit.Abstractions;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>
/// What the health page says after the app was started again and nobody has used the database: the same as before,
/// from the disk alone. A set-up of its own on the same disk is the app after the restart.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class BackupReportTests(PostgresFixture fixture, ITestOutputHelper output)
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    /// <summary>Written down too: the alert, .github/workflows/backup-alert.yml, can then be tried with the real text.</summary>
    private string Header(BackupSetUp setUp)
    {
        var header = setUp.Status.Current.ToHeader(setUp.Clock.GetUtcNow());
        output.WriteLine($"X-Backup: {header}");
        return header;
    }

    /// <summary>A request that does not touch the database.</summary>
    private async Task<string> RequestAsync(BackupSetUp setUp, BackupHousekeeping? housekeeping = null)
    {
        housekeeping ??= setUp.Housekeeping();
        housekeeping.AfterRequest();
        await housekeeping.Running.WaitAsync(Patience);
        return Header(setUp);
    }

    private static BackupSetUp Restarted(BackupDatabase database, BackupSetUp before, TimeSpan later)
    {
        var setUp = new BackupSetUp(database.Source, before.Disk, ownsDisk: false);
        setUp.Clock.SetUtcNow(before.Clock.GetUtcNow() + later);
        return setUp;
    }

    [Fact]
    public async Task A_much_smaller_newest_is_told_after_a_restart_until_age_deletes_the_full_copy()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var before = new BackupSetUp(database.Source);
        for (var i = 0; i < 10; i++)
        {
            await database.PutAsync("user-1", $"r-{i}");
        }

        await before.Run().RunAsync(default);
        await database.RunAsync("DELETE FROM recipevault.documents WHERE id <> 'r-0'");
        await before.NextDayAsync();
        Assert.Equal("smaller; age-hours=0; checked-hours-ago=0; full-copy-days-left=28", Header(before));

        using var after = Restarted(database, before, TimeSpan.FromHours(1));
        var housekeeping = after.Housekeeping();
        Assert.Equal("smaller; age-hours=1; checked-hours-ago=1; full-copy-days-left=27", await RequestAsync(after, housekeeping));

        after.Clock.Advance(TimeSpan.FromDays(26));
        Assert.Equal("smaller; age-hours=625; checked-hours-ago=625; full-copy-days-left=1", await RequestAsync(after, housekeeping));
        Assert.Equal(2, after.Backups.Count);

        // 24 hours before it can go at the soonest (see the test below), and then the last day it is there.
        after.Clock.Advance(TimeSpan.FromHours(23));
        Assert.EndsWith("; full-copy-days-left=1", await RequestAsync(after, housekeeping), StringComparison.Ordinal);
        after.Clock.Advance(TimeSpan.FromHours(1));
        Assert.EndsWith("; full-copy-days-left=0", await RequestAsync(after, housekeeping), StringComparison.Ordinal);

        // The day on which it goes: there is nothing left to compare with.
        after.Clock.Advance(TimeSpan.FromDays(1));
        Assert.StartsWith("ok; ", await RequestAsync(after, housekeeping), StringComparison.Ordinal);
        Assert.Single(after.Backups);
    }

    /// <summary>
    /// The app is started again every hour, so the copy is deleted as soon as it ever can be. Held against that
    /// moment and not against a calculation: no header before it promised more than was left, and none a day less.
    /// </summary>
    [Fact]
    public async Task The_days_left_never_promise_more_than_is_left_until_the_copy_is_really_deleted()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var before = new BackupSetUp(database.Source);
        for (var i = 0; i < 10; i++)
        {
            await database.PutAsync("user-1", $"r-{i}");
        }

        await before.Run().RunAsync(default);
        var full = before.Backups[0];
        await database.RunAsync("DELETE FROM recipevault.documents WHERE id <> 'r-0'");
        await before.NextDayAsync();

        var promised = new List<int>();
        while (true)
        {
            using var started = Restarted(database, before, TimeSpan.FromHours(promised.Count));
            var header = await RequestAsync(started);
            if (!File.Exists(full))
            {
                Assert.DoesNotContain("full-copy", header, StringComparison.Ordinal);
                break;
            }

            promised.Add(int.Parse(header.Split("full-copy-days-left=")[1]));
        }

        // The last hour in which it was there is the last of which it is certain.
        var lastSeen = promised.Count - 1;
        Assert.Equal(28 * 24, lastSeen);
        Assert.All(promised, (days, hour) => Assert.Equal((lastSeen - hour) / 24, days));
    }

    [Fact]
    public async Task Too_much_on_the_disk_is_told_after_a_restart()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var before = new BackupSetUp(database.Source);
        await database.PutAsync("user-1", "r-1", data: RandomNumberGenerator.GetBytes(1_500_000));
        await before.Run().RunAsync(default);

        using var after = Restarted(database, before, TimeSpan.Zero);
        after.Options.MaxTotalMegabytes = 1;

        Assert.Equal("over-limit; age-hours=0; checked-hours-ago=0", await RequestAsync(after));
    }

    [Theory]
    [InlineData(9, "pending")]
    [InlineData(11, "failed; age-hours=24; checked-hours-ago=24")]
    public async Task A_failed_last_try_is_told_after_a_restart_once_it_cannot_be_running_any_more(int minutes, string header)
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var before = new BackupSetUp(database.Source);
        await database.PutAsync("user-1", "r-1");
        await before.Run().RunAsync(default);
        await database.PutAsync("user-1", "r-2");
        before.Clock.Advance(TimeSpan.FromDays(1));
        await Assert.ThrowsAsync<IOException>(() => before.Run(_ => throw new IOException("full")).RunAsync(default));

        using var after = Restarted(database, before, TimeSpan.FromMinutes(minutes));
        Assert.Equal(header, await RequestAsync(after));

        // A backup that works ends it.
        await after.NextDayAsync();
        Assert.Equal("ok; age-hours=0; checked-hours-ago=0", Header(after));
    }

    [Fact]
    public async Task The_very_first_try_that_failed_is_told_after_a_restart_too()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var before = new BackupSetUp(database.Source);
        await Assert.ThrowsAsync<IOException>(() => before.Run(_ => throw new IOException("full")).RunAsync(default));

        using var after = Restarted(database, before, TimeSpan.FromHours(1));

        Assert.Equal("failed", await RequestAsync(after));
    }

    [Fact]
    public async Task To_look_at_the_disk_does_not_end_a_failure_but_a_run_that_finds_nothing_new_does()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        await database.PutAsync("user-1", "r-1");
        await setUp.Run().RunAsync(default);

        // As when the database could not be reached, which leaves nothing on the disk.
        setUp.Status.SetFailed();
        setUp.Clock.Advance(TimeSpan.FromDays(1));
        Assert.Equal("failed; age-hours=24; checked-hours-ago=24", await RequestAsync(setUp));

        await setUp.Run().RunAsync(default);
        Assert.Equal("ok; age-hours=24; checked-hours-ago=0", Header(setUp));
        setUp.Clock.Advance(TimeSpan.FromHours(13));
        Assert.Equal("ok; age-hours=37; checked-hours-ago=13", await RequestAsync(setUp));
    }

    [Fact]
    public async Task A_backup_that_another_instance_made_ends_a_failure()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        setUp.Status.SetFailed();
        using var other = Restarted(database, setUp, TimeSpan.Zero);
        await other.Run().RunAsync(default);

        await setUp.Run().RunAsync(default);

        Assert.Equal("ok; age-hours=0; checked-hours-ago=0", Header(setUp));
    }

    [Fact]
    public void What_was_reported_meanwhile_is_not_overwritten()
    {
        var status = new BackupStatus(BackupReport.Pending);
        var seen = status.Current;
        var newer = new BackupReport(BackupReport.Smaller);
        status.Set(newer);

        status.Replace(seen, new BackupReport(BackupReport.Ok));
        Assert.Same(newer, status.Current);

        status.Replace(newer, new BackupReport(BackupReport.Ok));
        Assert.Equal(BackupReport.Ok, status.Current.Outcome);
    }
}
