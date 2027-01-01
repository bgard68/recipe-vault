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
/// A quiet time: requests come, such as health checks, but none that uses the database. The newest backup is
/// followed by a new one all the same before it is too old, and the database is woken for nothing else.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class BackupRenewalTests(PostgresFixture fixture)
{
    private const string Woken = "The newest backup is nearly too old";

    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    private static async Task<bool> AnyHoldsAsync(BackupSetUp setUp, string text)
    {
        foreach (var file in setUp.Backups)
        {
            await using var backup = await BackupFile.OpenAsync(file, TestKeys.Private, default);
            using var documents = new MemoryStream();
            await backup.ReadAsync(documents, default);
            if (documents.ToArray().AsSpan().IndexOf(Encoding.UTF8.GetBytes(text)) >= 0)
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>A request that does not touch the database, and all that it sets off.</summary>
    private static async Task RequestAsync(BackupHousekeeping housekeeping, BackupTrigger trigger)
    {
        housekeeping.AfterRequest();
        await housekeeping.Running.WaitAsync(Patience);
        await trigger.Running.WaitAsync(Patience);
    }

    private static int TimesWoken(BackupSetUp setUp) =>
        setUp.Log.Entries.Count(entry => entry.Text.StartsWith(Woken, StringComparison.Ordinal));

    private static async Task<BackupSetUp> WithOneBackupAsync(BackupDatabase database)
    {
        var setUp = new BackupSetUp(database.Source);
        await database.PutAsync("user-1", "GONE");
        await setUp.Run().RunAsync(default);
        await database.RunAsync("DELETE FROM recipevault.documents WHERE id = 'GONE'");
        return setUp;
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task What_was_deleted_before_a_quiet_time_is_in_no_backup_after_30_days(bool isLarge)
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        setUp.Options.WeeklyAboveMegabytes = 1;
        await database.PutAsync("user-1", "stays", data: new byte[isLarge ? 2_000_000 : 10]);
        await database.PutAsync("user-1", "GONE");
        await setUp.Run().RunAsync(default);
        await database.RunAsync("DELETE FROM recipevault.documents WHERE id = 'GONE'");
        await using var trigger = setUp.Trigger();
        var housekeeping = setUp.Housekeeping(trigger: trigger);

        for (var hour = 1; hour <= 100 * 24; hour++)
        {
            setUp.Clock.Advance(TimeSpan.FromHours(1));
            var (timesBefore, runBefore) = (TimesWoken(setUp), trigger.Running);
            await RequestAsync(housekeeping, trigger);
            Assert.Equal(TimesWoken(setUp) == timesBefore, ReferenceEquals(runBefore, trigger.Running));
            if (hour % 24 == 0)
            {
                Assert.Equal(hour < 30 * 24, await AnyHoldsAsync(setUp, "GONE") || hour is >= 27 * 24 and < 30 * 24);
                Assert.True(setUp.Clock.GetUtcNow() - setUp.Status.Current.LastGoodAt <= TimeSpan.FromDays(28.5));
            }
        }

        // Every 28 days or a little less, and never for an unchanged database on the days between.
        Assert.Equal(3, TimesWoken(setUp));
        Assert.InRange(setUp.Backups.Count, 1, 2);
        Assert.Single(Directory.GetFiles(setUp.Folder, BackupRenewal.MarkerStart + "*"));
    }

    /// <summary>With the smallest age that is allowed, the newest is nearly too old before its week is over.</summary>
    [Fact]
    public async Task A_large_database_with_a_short_age_does_not_wait_for_the_week()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        (setUp.Options.WeeklyAboveMegabytes, setUp.Options.MaxAgeDays) = (1, BackupSweep.MinAgeDays);
        await database.PutAsync("user-1", "r-1", data: new byte[2_000_000]);
        await setUp.Run().RunAsync(default);
        await using var trigger = setUp.Trigger();
        var housekeeping = setUp.Housekeeping(trigger: trigger);

        setUp.Clock.Advance(TimeSpan.FromDays(5));
        await RequestAsync(housekeeping, trigger);
        Assert.Single(setUp.Backups);
        setUp.Clock.Advance(TimeSpan.FromDays(1));
        await RequestAsync(housekeeping, trigger);

        Assert.Equal(2, setUp.Backups.Count);
    }

    [Fact]
    public async Task While_it_fails_it_is_tried_once_a_day_however_often_the_app_starts()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = await WithOneBackupAsync(database);
        setUp.Clock.Advance(TimeSpan.FromDays(27));
        var tries = new List<DateTime>();

        for (var hour = 0; hour < 10 * 24; hour++)
        {
            setUp.Clock.Advance(TimeSpan.FromHours(1));
            await using var trigger = setUp.Trigger(_ =>
            {
                tries.Add(setUp.Clock.GetUtcNow().UtcDateTime);
                throw new IOException("full");
            });
            await RequestAsync(setUp.Housekeeping(trigger: trigger), trigger);
        }

        Assert.Equal(tries.Count, tries.Select(at => at.Date).Distinct().Count());
        Assert.Equal(tries.Count, TimesWoken(setUp));
        Assert.InRange(tries.Count, 8, 11);
        Assert.Equal(BackupReport.Failed, setUp.Status.Current.Outcome);
        Assert.Single(setUp.Backups);

        // And when it works again, the old one goes.
        setUp.Clock.Advance(TimeSpan.FromDays(1));
        await using var working = setUp.Trigger();
        await RequestAsync(setUp.Housekeeping(trigger: working), working);
        Assert.Single(setUp.Backups);
        Assert.False(await AnyHoldsAsync(setUp, "GONE"));
        Assert.Equal(BackupReport.Ok, setUp.Status.Current.Outcome);
    }

    [Fact]
    public async Task A_database_that_cannot_be_reached_is_tried_once_a_day_too()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = await WithOneBackupAsync(database);
        await using var nowhere = PostgresConnections.Create(new PostgresOptions
        {
            ConnectionString = new NpgsqlConnectionStringBuilder(database.Options.ConnectionString) { Port = 1, Timeout = 1 }.ConnectionString,
        });
        using var unreachable = new BackupSetUp(nowhere, setUp.Disk, ownsDisk: false);
        unreachable.Clock.Advance(TimeSpan.FromDays(28));

        for (var hour = 0; hour < 48; hour += 6)
        {
            await using var trigger = unreachable.Trigger();
            await RequestAsync(unreachable.Housekeeping(trigger: trigger), trigger);
            unreachable.Clock.Advance(TimeSpan.FromHours(6));
        }

        // From noon to noon two days later: three days.
        Assert.Equal(3, TimesWoken(unreachable));
        Assert.Equal(3, unreachable.Log.Entries.Count(entry => entry.Level == LogLevel.Error));
        Assert.Single(setUp.Backups);
    }

    [Fact]
    public async Task After_a_failed_backup_the_database_is_not_woken_before_the_next_try_is_due()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = await WithOneBackupAsync(database);
        setUp.Clock.Advance(TimeSpan.FromDays(28));
        await Assert.ThrowsAsync<IOException>(() => setUp.Run(_ => throw new IOException("full")).RunAsync(default));
        await using var trigger = setUp.Trigger();
        var housekeeping = setUp.Housekeeping(trigger: trigger);

        await RequestAsync(housekeeping, trigger);
        setUp.Clock.Advance(TimeSpan.FromMinutes(59));
        await RequestAsync(housekeeping, trigger);
        Assert.Equal(0, TimesWoken(setUp));

        setUp.Clock.Advance(TimeSpan.FromMinutes(1));
        await RequestAsync(housekeeping, trigger);
        Assert.Equal(1, TimesWoken(setUp));
        Assert.Equal(2, setUp.Backups.Count);
    }

    [Fact]
    public async Task Of_many_instances_one_wakes_the_database()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = await WithOneBackupAsync(database);
        setUp.Clock.Advance(TimeSpan.FromDays(28));
        var instances = Enumerable.Range(0, 8).Select(_ => setUp.Trigger()).Select(trigger => (trigger, setUp.Housekeeping(trigger: trigger))).ToList();

        await Task.WhenAll(instances.Select(instance => Task.Run(() => RequestAsync(instance.Item2, instance.trigger))));

        Assert.Equal(1, TimesWoken(setUp));
        Assert.Equal(2, setUp.Backups.Count);
        Assert.DoesNotContain(setUp.Log.Entries, entry => entry.Level >= LogLevel.Error);
        foreach (var (trigger, _) in instances)
        {
            await trigger.DisposeAsync();
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task As_the_app_registers_it_it_renews_with_a_key_and_only_sweeps_without(bool hasKey)
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = await WithOneBackupAsync(database);
        setUp.Clock.Advance(TimeSpan.FromDays(28));
        await using var services = new ServiceCollection()
            .AddSingleton<TimeProvider>(setUp.Clock)
            .AddSingleton(database.Source)
            .AddSingleton(new PostgresPurge(database.Source, setUp.Clock))
            .AddPostgresBackup(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Backup:DiskRoot"] = setUp.Disk,
                ["Backup:PublicKey"] = hasKey ? setUp.Options.PublicKey : "",
            }).Build())
            .BuildServiceProvider();

        var housekeeping = services.GetRequiredService<BackupHousekeeping>();
        housekeeping.AfterRequest();
        await housekeeping.Running.WaitAsync(Patience);
        await (services.GetService<BackupTrigger>()?.Running ?? Task.CompletedTask).WaitAsync(Patience);

        Assert.Equal(hasKey ? 2 : 1, setUp.Backups.Count);
    }
}
