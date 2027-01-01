using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.Postgres.Backup;
using RecipeVault.PostgresTests.Backup;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>The gateway sets off the daily backup after a call, and the call neither waits for it nor fails with it.</summary>
[Collection(PostgresCollection.Name)]
public sealed class BackupAfterUseTests(PostgresFixture fixture)
{
    private static readonly CancellationToken None = CancellationToken.None;
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    private static Task<int> ReadAsync(PostgresDatabase gateway) => gateway.ReadAsync("user-1", (d, t) => d.CountAsync("recipe", t), None);

    [Theory]
    [InlineData("read")]
    [InlineData("long read")]
    [InlineData("write")]
    public async Task Every_kind_of_call_sets_it_off_also_without_a_purge(string call)
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        await using var trigger = setUp.Trigger();
        var gateway = new PostgresDatabase(database.Source, TimeProvider.System, backup: trigger);

        await (call switch
        {
            "read" => ReadAsync(gateway),
            "long read" => gateway.ReadLongAsync("user-1", (d, t) => d.CountAsync("recipe", t), None),
            _ => (Task)gateway.WriteAsync("user-1", (d, t) => d.DeleteAsync("r-1", t), None),
        });
        await trigger.Running.WaitAsync(Patience);

        Assert.Single(setUp.Backups);
    }

    [Fact]
    public async Task The_call_is_answered_while_the_backup_is_still_running()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        var held = new TaskCompletionSource();
        await using var trigger = setUp.Trigger(path => new WatchedFile(path, _ => held.Task));
        var gateway = new PostgresDatabase(database.Source, TimeProvider.System, backup: trigger);

        Assert.Equal(0, await ReadAsync(gateway).WaitAsync(Patience));

        Assert.False(trigger.Running.IsCompleted);
        held.SetResult();
        await trigger.Running.WaitAsync(Patience);
        Assert.Single(setUp.Backups);
    }

    [Fact]
    public async Task A_backup_that_fails_does_not_fail_the_call()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        await using var trigger = setUp.Trigger(_ => throw new IOException("no disk"));
        var gateway = new PostgresDatabase(database.Source, TimeProvider.System, backup: trigger);

        Assert.Equal(0, await ReadAsync(gateway));
        await trigger.Running.WaitAsync(Patience);
        Assert.Equal(0, await ReadAsync(gateway));

        Assert.Empty(setUp.Backups);
        Assert.NotEqual(BackupReport.Ok, setUp.Status.Current.Outcome);
    }
}
