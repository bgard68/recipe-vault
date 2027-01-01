using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>
/// How long a backup stays, for what the privacy page says: 30 days, and only the newest for longer while
/// nothing newer can follow it.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class BackupAgeTests(PostgresFixture fixture)
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    private static async Task<byte[]> DocumentsAsync(string file)
    {
        await using var backup = await BackupFile.OpenAsync(file, TestKeys.Private, default);
        using var documents = new MemoryStream();
        await backup.ReadAsync(documents, default);
        return documents.ToArray();
    }

    private static async Task<bool> AnyHoldsAsync(BackupSetUp setUp, string text)
    {
        foreach (var file in setUp.Backups)
        {
            if ((await DocumentsAsync(file)).AsSpan().IndexOf(Encoding.UTF8.GetBytes(text)) >= 0)
            {
                return true;
            }
        }

        return false;
    }

    private static async Task<TimeSpan> OldestAsync(BackupSetUp setUp)
    {
        var listing = await new BackupFolder(setUp.Disk, setUp.Folder).ListAsync(setUp.Clock.GetUtcNow(), default);
        return setUp.Clock.GetUtcNow() - listing.Backups[^1].Header.CreatedAt;
    }

    /// <summary>A request that does not touch the database, such as a health check.</summary>
    private static async Task RequestAsync(BackupHousekeeping housekeeping)
    {
        housekeeping.AfterRequest();
        await housekeeping.Running.WaitAsync(Patience);
    }

    [Fact]
    public async Task In_daily_use_what_was_deleted_is_in_no_backup_after_30_days()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        setUp.Options.Keep = 100;
        await database.PutAsync("user-1", "GONE");
        await setUp.NextDayAsync();
        await database.RunAsync("DELETE FROM recipevault.documents WHERE id = 'GONE'");

        for (var day = 1; day <= 30; day++)
        {
            await database.PutAsync("user-1", "daily", $"{{\"day\":{day}}}");
            await setUp.NextDayAsync();
            Assert.True(await OldestAsync(setUp) <= TimeSpan.FromDays(30));
            Assert.Equal(day < 30, await AnyHoldsAsync(setUp, "GONE"));
        }

        Assert.Equal(30, setUp.Backups.Count);
    }

    /// <summary>With the settings as they come: one for each day, and none before its age.</summary>
    [Fact]
    public async Task After_45_days_with_a_change_every_day_there_are_30_and_the_oldest_is_29_days_old()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        for (var day = 1; day <= 45; day++)
        {
            await database.PutAsync("user-1", "daily", $"{{\"day\":{day}}}");
            await setUp.NextDayAsync();
            Assert.Equal(Math.Min(day, 30), setUp.Backups.Count);
        }

        Assert.Equal(TimeSpan.FromDays(29), await OldestAsync(setUp));
    }

    [Fact]
    public async Task In_a_quiet_month_all_but_the_newest_go_without_the_database_and_that_one_at_the_next_use()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        for (var day = 0; day < 3; day++)
        {
            await database.PutAsync("user-1", $"GONE-{day}");
            await setUp.NextDayAsync();
        }

        // Deleted on the day of the last backup, and then nobody uses the app. Only health checks come.
        await database.RunAsync("DELETE FROM recipevault.documents");
        var newest = setUp.Backups[^1];
        var housekeeping = setUp.Housekeeping();
        for (var day = 1; day <= 60; day++)
        {
            setUp.Clock.Advance(TimeSpan.FromDays(1));
            await RequestAsync(housekeeping);
            Assert.True(day < 29 || setUp.Backups.Count == 1);
        }

        Assert.Equal([newest], setUp.Backups);

        await setUp.NextDayAsync();
        Assert.DoesNotContain(newest, setUp.Backups);
        Assert.Single(setUp.Backups);
        Assert.False(await AnyHoldsAsync(setUp, "GONE"));
    }

    [Fact]
    public async Task While_backups_fail_the_old_ones_still_go_and_the_newest_stays()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        for (var day = 0; day < 3; day++)
        {
            await database.PutAsync("user-1", $"r-{day}");
            await setUp.NextDayAsync();
        }

        var newest = setUp.Backups[^1];
        await database.PutAsync("user-1", "later");
        for (var day = 0; day < 40; day++)
        {
            setUp.Clock.Advance(TimeSpan.FromDays(1));
            await Assert.ThrowsAsync<IOException>(() => setUp.Run(_ => throw new IOException("full")).RunAsync(default));
        }

        Assert.Equal([newest], setUp.Backups);

        // With a key that cannot be used too, because the sweep comes before the key is looked at.
        await setUp.NextDayAsync();
        setUp.Options.PublicKey = "broken";
        File.Copy(setUp.Backups[0], setUp.Backups[0] + ".copy" + BackupFolder.Ending);
        setUp.Clock.Advance(TimeSpan.FromDays(40));
        await Assert.ThrowsAsync<BackupException>(() => setUp.Run().RunAsync(default));
        Assert.Single(setUp.Backups);
    }

    [Fact]
    public async Task A_clock_that_goes_back_deletes_nothing_and_holds_up_neither_backup_nor_sweep()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        var housekeeping = setUp.Housekeeping();
        await database.PutAsync("user-1", "r-1");
        await setUp.Run().RunAsync(default);
        var right = setUp.Backups[0];

        // Ten days ahead by mistake, and back.
        var ahead = new BackupSetUp(database.Source, setUp.Disk);
        ahead.Clock.Advance(TimeSpan.FromDays(10));
        await database.PutAsync("user-1", "r-2");
        await ahead.Run().RunAsync(default);
        var wrong = setUp.Backups[^1];
        await RequestAsync(housekeeping);
        Assert.Equal([right, wrong], setUp.Backups);

        // The next day is not taken for done, and the wrong one does not count as the newest.
        await database.PutAsync("user-1", "r-3");
        await setUp.NextDayAsync();
        Assert.Equal(3, setUp.Backups.Count);
        Assert.Contains("1 backups say they were made later than now", setUp.Log.All, StringComparison.Ordinal);
        await setUp.Run().RunAsync(default);
        Assert.Equal(3, setUp.Backups.Count);

        // It goes at its own time, so as many days late as the clock was wrong.
        setUp.Clock.Advance(TimeSpan.FromDays(37));
        await RequestAsync(housekeeping);
        Assert.Contains(wrong, setUp.Backups);
        setUp.Clock.Advance(TimeSpan.FromDays(3));
        await database.PutAsync("user-1", "r-4");
        await setUp.Run().RunAsync(default);
        Assert.Single(setUp.Backups);
    }

    [Fact]
    public async Task Triggers_that_saw_a_clock_far_ahead_do_not_wait_for_that_day()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var ahead = new BackupSetUp(database.Source);
        var today = ahead.Clock.GetUtcNow();
        ahead.Clock.Advance(TimeSpan.FromDays(50));
        var clock = new SettableClock(ahead.Clock.GetUtcNow());
        var housekeeping = ahead.Housekeeping(clock);
        await using var trigger = ahead.Trigger(clock: clock);
        await RequestAsync(housekeeping);
        trigger.AfterUse();
        await trigger.Running.WaitAsync(Patience);
        var (swept, backedUp) = (housekeeping.Running, trigger.Running);

        clock.Now = today;
        housekeeping.AfterRequest();
        trigger.AfterUse();

        Assert.NotSame(swept, housekeeping.Running);
        Assert.NotSame(backedUp, trigger.Running);
        await housekeeping.Running.WaitAsync(Patience);
        await trigger.Running.WaitAsync(Patience);
        Assert.Equal(2, ahead.Backups.Count);
    }

    [Fact]
    public async Task Two_instances_that_sweep_and_back_up_at_once_leave_the_newest()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        for (var day = 0; day < 6; day++)
        {
            await database.PutAsync("user-1", $"r-{day}");
            await setUp.NextDayAsync();
        }

        await database.PutAsync("user-1", "last");
        setUp.Clock.Advance(TimeSpan.FromDays(40));
        var instances = Enumerable.Range(0, 6).Select(_ => (Sweep: setUp.Housekeeping(), Run: setUp.Run())).ToList();

        await Task.WhenAll(instances.Select(instance => Task.Run(async () =>
        {
            await RequestAsync(instance.Sweep);
            await instance.Run.RunAsync(default);
        })));

        Assert.Single(setUp.Backups);
        Assert.True(await AnyHoldsAsync(setUp, "last"));
        Assert.DoesNotContain(setUp.Log.Entries, entry => entry.Text.Contains("could not be looked for", StringComparison.Ordinal));
    }

    [Fact]
    public async Task The_sweep_runs_once_a_day_and_again_after_every_start()
    {
        using var setUp = new BackupSetUp(fixture.Source);
        var housekeeping = setUp.Housekeeping();
        housekeeping.AfterRequest();
        var first = housekeeping.Running;
        await first.WaitAsync(Patience);

        setUp.Clock.Advance(TimeSpan.FromHours(11));
        housekeeping.AfterRequest();
        Assert.Same(first, housekeeping.Running);
        setUp.Clock.Advance(TimeSpan.FromHours(1));
        housekeeping.AfterRequest();
        Assert.NotSame(first, housekeeping.Running);

        var restarted = setUp.Housekeeping();
        var before = restarted.Running;
        restarted.AfterRequest();
        Assert.NotSame(before, restarted.Running);
        await Task.WhenAll(housekeeping.Running, restarted.Running).WaitAsync(Patience);

        // It makes no folder and logs nothing when there is nothing.
        Assert.False(Directory.Exists(setUp.Folder));
        Assert.Empty(setUp.Log.Entries);
    }

    [Fact]
    public async Task Damaged_and_unfinished_files_go_too()
    {
        using var setUp = new BackupSetUp(fixture.Source);
        Directory.CreateDirectory(setUp.Folder);
        foreach (var (name, days) in new[] { ("old.rvbackup", 30), ("young.rvbackup", 28), ("old.partial", 1) })
        {
            var file = Path.Combine(setUp.Folder, name);
            await File.WriteAllTextAsync(file, "damaged");
            File.SetLastWriteTimeUtc(file, setUp.Clock.GetUtcNow().UtcDateTime.AddDays(-days));
        }

        await RequestAsync(setUp.Housekeeping());

        Assert.Equal(["young.rvbackup"], Directory.GetFiles(setUp.Folder).Select(Path.GetFileName));
    }

    [Theory]
    [InlineData(7)]
    [InlineData(0)]
    [InlineData(366)]
    public async Task An_age_outside_the_limits_deletes_nothing_and_is_told(int days)
    {
        using var setUp = new BackupSetUp(fixture.Source);
        setUp.Options.MaxAgeDays = days;

        await RequestAsync(setUp.Housekeeping());

        Assert.Equal([(LogLevel.Error, "Old backups could not be looked for (BackupException, Settings)")], setUp.Log.Entries);
    }

    [Fact]
    public async Task With_backups_turned_off_the_old_ones_still_go()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        for (var day = 0; day < 2; day++)
        {
            await database.PutAsync("user-1", $"r-{day}");
            await setUp.NextDayAsync();
        }

        var newest = setUp.Backups[^1];
        setUp.Clock.Advance(TimeSpan.FromDays(60));
        await using var services = new ServiceCollection()
            .AddSingleton<TimeProvider>(setUp.Clock)
            .AddPostgresBackup(new ConfigurationBuilder().AddInMemoryCollection(
                new Dictionary<string, string?> { ["Backup:DiskRoot"] = setUp.Disk }).Build())
            .BuildServiceProvider();

        await RequestAsync(services.GetRequiredService<BackupHousekeeping>());

        Assert.Equal([newest], setUp.Backups);
        Assert.Equal(BackupReport.Off, services.GetRequiredService<BackupStatus>().Current.Outcome);
    }

    /// <summary>A clock that can be set back, which the fake one refuses.</summary>
    private sealed class SettableClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;

        public override DateTimeOffset GetUtcNow() => Now;
    }
}
