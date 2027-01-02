using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>A backup set off by ordinary use: beside the request, once, and never the request's problem.</summary>
[Collection(PostgresCollection.Name)]
public sealed class BackupTriggerTests(PostgresFixture fixture)
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    [Fact]
    public async Task The_first_use_of_each_day_sets_one_off()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        await database.PutAsync("user-1", "r-1");
        using var setUp = new BackupSetUp(database.Source);
        await using var trigger = setUp.Trigger();
        Assert.Equal(BackupReport.Pending, setUp.Status.Current.Outcome);

        trigger.AfterUse();
        await trigger.Running.WaitAsync(Patience);
        await database.PutAsync("user-1", "r-2");
        var firstRun = trigger.Running;
        trigger.AfterUse();
        Assert.Same(firstRun, trigger.Running);

        setUp.Clock.Advance(TimeSpan.FromHours(12));
        trigger.AfterUse();
        await trigger.Running.WaitAsync(Patience);

        Assert.Equal(2, setUp.Backups.Count);
        Assert.Equal(BackupReport.Ok, setUp.Status.Current.Outcome);
    }

    [Fact]
    public async Task The_call_does_not_wait_and_a_second_one_starts_nothing()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        var goOn = new TaskCompletionSource();
        var files = 0;
        await using var trigger = setUp.Trigger(path =>
        {
            Interlocked.Increment(ref files);
            return new WatchedFile(path, _ => goOn.Task);
        });

        Parallel.For(0, 50, _ => trigger.AfterUse());

        Assert.False(trigger.Running.IsCompleted);
        goOn.SetResult();
        await trigger.Running.WaitAsync(Patience);
        Assert.Equal(1, files);
        Assert.Single(setUp.Backups);
    }

    [Fact]
    public async Task A_failure_is_told_as_type_and_code_and_tried_again_later()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        await database.PutAsync("SECRET-user", "SECRET-id", "{\"title\":\"SECRET\"}");
        using var setUp = new BackupSetUp(database.Source);
        var full = true;
        await using var trigger = setUp.Trigger(path => full
            ? throw new IOException($"There is not enough space on the disk: '{path}' SECRET", unchecked((int)0x80070070))
            : BackupFolder.CreateFile(path));

        trigger.AfterUse();
        await trigger.Running.WaitAsync(Patience);

        Assert.Equal(BackupReport.Failed, setUp.Status.Current.Outcome);
        Assert.Equal([(LogLevel.Error, "The backup failed (IOException, 0x80070070)")], setUp.Log.Entries);

        full = false;
        setUp.Clock.Advance(TimeSpan.FromHours(1));
        trigger.AfterUse();
        await trigger.Running.WaitAsync(Patience);

        Assert.Equal(BackupReport.Ok, setUp.Status.Current.Outcome);
        AssertNothingPrivate(setUp);
    }

    [Theory]
    [InlineData("SECRET-key", "backups", "Settings")]
    [InlineData(null, "../SECRET", "Settings")]
    public async Task Settings_that_cannot_be_used_fail_the_backup_and_nothing_else(string? key, string folder, string code)
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        setUp.Options.PublicKey = key ?? setUp.Options.PublicKey;
        setUp.Options.Folder = folder;
        await using var trigger = setUp.Trigger();

        trigger.AfterUse();
        await trigger.Running.WaitAsync(Patience);

        Assert.Equal(BackupReport.Failed, setUp.Status.Current.Outcome);
        Assert.Equal([(LogLevel.Error, $"The backup failed (BackupException, {code})")], setUp.Log.Entries);
    }

    [Fact]
    public async Task A_database_that_refuses_is_told_by_its_code()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        await database.PutAsync("SECRET-user", "r-1");
        await database.RunAsync("REVOKE SELECT ON recipevault.documents FROM recipevault_app");
        using var setUp = new BackupSetUp(database.Source);
        await using var trigger = setUp.Trigger();

        trigger.AfterUse();
        await trigger.Running.WaitAsync(Patience);

        Assert.Equal([(LogLevel.Error, "The backup failed (PostgresException, SQLSTATE 42501)")], setUp.Log.Entries);
        Assert.Empty(setUp.Partials);
    }

    [Fact]
    public async Task Stopping_the_app_stops_the_backup_and_waits_until_it_has_cleaned_up()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        await database.PutPicturesAsync(5, 100_000);
        using var setUp = new BackupSetUp(database.Source);
        var begun = new TaskCompletionSource();
        var trigger = setUp.Trigger(path => new WatchedFile(path, (_, stop) =>
        {
            // Until the stop has reached it, as in HangAsync.
            begun.TrySetResult();
            return Task.Delay(Timeout.InfiniteTimeSpan, stop);
        }));
        trigger.AfterUse();
        await begun.Task.WaitAsync(Patience);

        await trigger.DisposeAsync().AsTask().WaitAsync(Patience);

        Assert.True(trigger.Running.IsCompletedSuccessfully);
        Assert.Empty(setUp.Backups);
        Assert.Empty(setUp.Partials);
        Assert.Equal(LogLevel.Information, Assert.Single(setUp.Log.Entries).Level);
        setUp.Clock.Advance(TimeSpan.FromDays(1));
        var last = trigger.Running;
        trigger.AfterUse();
        Assert.Same(last, trigger.Running);
    }

    /// <summary>However often the app is stopped in good order, the next start may try at once. What failed before still counts.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task One_that_was_stopped_with_the_app_is_no_failed_try(bool failedBefore)
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        var attempts = Path.Combine(setUp.Folder, BackupAttempts.FileName);
        if (failedBefore)
        {
            await Assert.ThrowsAsync<IOException>(() => setUp.Run(_ => throw new IOException("full")).RunAsync(default));
            setUp.Clock.Advance(TimeSpan.FromHours(1));
        }

        var before = failedBefore ? await File.ReadAllTextAsync(attempts) : null;
        await HangAsync(setUp, async trigger => await trigger.DisposeAsync());

        Assert.Equal(before, File.Exists(attempts) ? await File.ReadAllTextAsync(attempts) : null);
        await setUp.Run().RunAsync(default);
        Assert.Single(setUp.Backups);
    }

    [Fact]
    public async Task One_that_took_too_long_is_a_failed_try()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);

        await HangAsync(setUp, _ =>
        {
            setUp.Clock.Advance(BackupTrigger.MaxTime);
            return Task.CompletedTask;
        });

        Assert.True(File.Exists(Path.Combine(setUp.Folder, BackupAttempts.FileName)));
        Assert.Equal(BackupReport.Failed, setUp.Status.Current.Outcome);
    }

    /// <summary>
    /// A run that gets as far as the first write and then no further, until it is ended so. The stop reaches it on
    /// another thread, so the write waits for the stop itself: a run let go earlier may finish before it is stopped.
    /// </summary>
    private static async Task HangAsync(BackupSetUp setUp, Func<BackupTrigger, Task> end)
    {
        var begun = new TaskCompletionSource();
        await using var trigger = setUp.Trigger(path => new WatchedFile(path, (_, stop) =>
        {
            begun.TrySetResult();
            return Task.Delay(Timeout.InfiniteTimeSpan, stop);
        }));
        trigger.AfterUse();
        await begun.Task.WaitAsync(Patience);
        await end(trigger).WaitAsync(Patience);
        await trigger.Running.WaitAsync(Patience);
    }

    [Fact]
    public async Task A_good_backup_logs_nothing_private_either_and_the_file_shows_nothing()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        await database.PutAsync("SECRET-user", "SECRET-id", "{\"title\":\"SECRET\"}", "SECRET picture"u8.ToArray());
        using var setUp = new BackupSetUp(database.Source);
        await using var trigger = setUp.Trigger();

        trigger.AfterUse();
        await trigger.Running.WaitAsync(Patience);

        AssertNothingPrivate(setUp);
        Assert.True((await File.ReadAllBytesAsync(setUp.Backups[0])).AsSpan().IndexOf("SECRET"u8) < 0);
    }

    [Fact]
    public async Task The_registration_gives_a_working_trigger_with_a_key_and_only_a_status_without()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        await using var with = Services(database.Source, new()
        {
            ["Backup:PublicKey"] = setUp.Options.PublicKey, ["Backup:DiskRoot"] = setUp.Disk, ["Backup:Keep"] = "3",
        });
        await using var without = Services(database.Source, []);

        var trigger = with.GetRequiredService<BackupTrigger>();
        trigger.AfterUse();
        await trigger.Running.WaitAsync(Patience);

        Assert.Equal(BackupReport.Ok, with.GetRequiredService<BackupStatus>().Current.Outcome);
        Assert.Single(setUp.Backups);
        Assert.Null(without.GetService<BackupTrigger>());
        Assert.Equal(BackupReport.Off, without.GetRequiredService<BackupStatus>().Current.Outcome);
    }

    private static ServiceProvider Services(NpgsqlDataSource source, Dictionary<string, string?> settings) =>
        new ServiceCollection()
            .AddSingleton(TimeProvider.System)
            .AddSingleton(source)
            .AddSingleton<PostgresPurge>()
            .AddPostgresBackup(new ConfigurationBuilder().AddInMemoryCollection(settings).Build())
            .BuildServiceProvider();

    private static void AssertNothingPrivate(BackupSetUp setUp)
    {
        Assert.NotEmpty(setUp.Log.Entries);
        Assert.DoesNotContain("SECRET", setUp.Log.All, StringComparison.Ordinal);
        Assert.DoesNotContain(setUp.Disk, setUp.Log.All, StringComparison.Ordinal);
        Assert.DoesNotContain(setUp.Options.PublicKey, setUp.Log.All, StringComparison.Ordinal);
    }
}
