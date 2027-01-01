using Microsoft.Extensions.Logging;
using Npgsql;
using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>Recipes that are lost step by step, and a second instance that comes a moment too late.</summary>
[Collection(PostgresCollection.Name)]
public sealed class BackupLossTests(PostgresFixture fixture)
{
    /// <summary>From now on there are this many pictures, all of them new, so that there is something to back up.</summary>
    private static async Task HasAsync(BackupDatabase database, int pictures, int bytesEach = 240_000)
    {
        await database.RunAsync("DELETE FROM recipevault.documents");
        await database.PutPicturesAsync(pictures, bytesEach);
    }

    [Fact]
    public async Task Over_the_size_limit_the_full_copy_stays_until_its_age_and_the_days_left_are_true()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        setUp.Options.MaxTotalMegabytes = 4;
        await HasAsync(database, 10);
        var full = await setUp.NextDayAsync();
        await HasAsync(database, 6);
        await setUp.NextDayAsync();
        Assert.Equal("ok; age-hours=0; checked-hours-ago=0", setUp.Header);
        Assert.Equal(2, setUp.Backups.Count);

        // All three would take too much. The six can go, but the ten cannot, though the six could stand in for them.
        for (var age = 2; age <= 29; age++)
        {
            await HasAsync(database, 4);
            await setUp.NextDayAsync();
            Assert.Equal($"smaller; age-hours=0; checked-hours-ago=0; full-copy-days-left={29 - age}", setUp.Header);
            Assert.Equal(2, setUp.Backups.Count);
            Assert.Equal(full, setUp.Backups[0]);
        }

        await HasAsync(database, 4);
        await setUp.NextDayAsync();
        Assert.DoesNotContain(full, setUp.Backups);
        Assert.Equal("ok; age-hours=0; checked-hours-ago=0", setUp.Header);
    }

    [Fact]
    public async Task Of_seven_in_between_none_pushes_the_full_copy_out()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);

        // As when the older ones could not be deleted for a while, or more were kept before.
        setUp.Options.Keep = 100;
        await HasAsync(database, 10, 1000);
        var full = await setUp.NextDayAsync();
        for (var day = 0; day < 7; day++)
        {
            await HasAsync(database, 6, 1000);
            await setUp.NextDayAsync();
        }

        setUp.Options.Keep = 7;
        await HasAsync(database, 4, 1000);
        await setUp.NextDayAsync();

        Assert.Equal(full, setUp.Backups[0]);
        Assert.Equal(8, setUp.Backups.Count);
        Assert.Equal("smaller; age-hours=0; checked-hours-ago=0; full-copy-days-left=21", setUp.Header);
    }

    /// <summary>The full copy and a small one are over the limit together, and neither can go.</summary>
    [Fact]
    public async Task While_it_stays_over_the_limit_new_ones_replace_each_other_it_is_told_and_a_full_disk_costs_nothing()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        setUp.Options.MaxTotalMegabytes = 4;
        await HasAsync(database, 10, 380_000);
        var full = await setUp.NextDayAsync();
        Assert.DoesNotContain(setUp.Log.Entries, entry => entry.Level == LogLevel.Warning);

        long? size = null;
        for (var day = 1; day <= 5; day++)
        {
            await HasAsync(database, 4, 380_000);
            var newest = await setUp.NextDayAsync();
            Assert.Equal([full, newest], setUp.Backups);
            Assert.StartsWith("smaller; ", setUp.Header, StringComparison.Ordinal);
            var now = setUp.Backups.Sum(file => new FileInfo(file).Length);
            Assert.InRange(now, 4L * 1024 * 1024, 6L * 1024 * 1024);
            Assert.InRange(now - (size ?? now), -1000, 1000);
            size = now;
            Assert.Equal(day, setUp.Log.Entries.Count(entry =>
                entry.Level == LogLevel.Warning && entry.Text.Contains("more than Backup:MaxTotalMegabytes", StringComparison.Ordinal)));
        }

        var before = setUp.Backups;
        await HasAsync(database, 4, 380_000);
        setUp.Clock.Advance(TimeSpan.FromDays(1));
        await using (var trigger = setUp.Trigger(path => new WatchedFile(
            path, length => length > 500_000 ? throw new IOException("There is not enough space on the disk") : Task.CompletedTask)))
        {
            trigger.AfterUse();
            await trigger.Running.WaitAsync(TimeSpan.FromSeconds(30));
        }

        Assert.Equal(before, setUp.Backups);
        Assert.Empty(setUp.Partials);
        Assert.StartsWith("failed; age-hours=24; ", setUp.Header, StringComparison.Ordinal);
    }

    /// <summary>
    /// It finds one due, and is held up on its way to the database until the other instance is done. Something is
    /// stored meanwhile, or it would make none for that reason alone.
    /// </summary>
    [Fact]
    public async Task One_that_found_a_backup_due_looks_again_when_it_has_the_lock()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var first = new BackupSetUp(database.Source);
        await database.PutAsync("user-1", "r-1");
        var onItsWay = new TaskCompletionSource();
        var goOn = new TaskCompletionSource();
        var builder = new NpgsqlDataSourceBuilder(database.Options.ConnectionString);
        builder.UsePhysicalConnectionInitializer(
            _ => throw new NotSupportedException("Nothing here connects without waiting."),
            async _ =>
            {
                onItsWay.TrySetResult();
                await goOn.Task;
            });
        await using var slow = builder.Build();
        using var second = new BackupSetUp(slow, first.Disk, ownsDisk: false);

        var late = second.Run().RunAsync(default);
        await onItsWay.Task.WaitAsync(TimeSpan.FromSeconds(30));
        await first.Run().RunAsync(default);
        var made = Assert.Single(first.Backups);
        await database.PutAsync("user-1", "r-2");
        goOn.SetResult();
        await late.WaitAsync(TimeSpan.FromSeconds(30));

        Assert.Equal([made], first.Backups);
        Assert.Equal("ok; age-hours=0; checked-hours-ago=0", second.Header);
    }
}
