using System.Security.Cryptography;
using Npgsql;
using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>What goes into a backup comes back out of it, all of it and as it was, or nothing does.</summary>
[Collection(PostgresCollection.Name)]
public sealed class BackupRoundTripTests(PostgresFixture fixture)
{
    private static async Task RestoreAsync(string file, NpgsqlDataSource target, RSA? key = null)
    {
        await using var backup = await BackupFile.OpenAsync(file, key ?? TestKeys.Private, default);
        await BackupRestore.RunAsync(backup, target, default);
        Assert.True(await BackupRestore.HoldsAsync(target, TableSummary.Of(backup.Header), default));
    }

    private static async Task FillAsync(BackupDatabase database, DateTimeOffset now)
    {
        await database.PutAsync("user-1", "r-1", """{"title":"Cr\u00e8me \u0000 br\u00fbl\u00e9e","n":1.50}""");
        await database.PutAsync("user-1", "r-2", "{\"title\":\"Zażółć 漢字 🍲\r\n\t\"}", expiresAt: now.AddDays(30).AddTicks(10));
        await database.PutAsync("user-2", "r-1", "{\"steps\":\"" + new string('x', 200_000) + "\"}");
        await database.PutAsync("user-2", "photo-1", data: RandomNumberGenerator.GetBytes(300_000));
        await database.PutAsync("user-2", "photo-2", data: []);
        await database.PutAsync("user-10", "r", "");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Every_document_comes_back_with_its_version_times_and_picture(bool asTheApp)
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await FillAsync(from, setUp.Clock.GetUtcNow());

        await setUp.Run().RunAsync(default);
        await RestoreAsync(Assert.Single(setUp.Backups), asTheApp ? to.Source : to.Admin);

        Assert.Equal(await from.EverythingAsync(), await to.EverythingAsync());
        Assert.Equal(BackupReport.Ok, setUp.Status.Current.Outcome);
        Assert.Contains($" documents, {new FileInfo(setUp.Backups[0]).Length} bytes in the file", setUp.Log.All, StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_empty_database_gives_a_backup_that_restores_to_nothing()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);

        await setUp.Run().RunAsync(default);
        await RestoreAsync(Assert.Single(setUp.Backups), to.Admin);

        Assert.Equal("", await to.EverythingAsync());
    }

    /// <summary>Once after the documents were counted and before the first is read, and once when part of them has been read.</summary>
    [Theory]
    [InlineData(0)]
    [InlineData(500_000)]
    public async Task What_is_stored_changed_and_deleted_during_a_backup_is_not_in_it(int whenWritten)
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await FillAsync(from, setUp.Clock.GetUtcNow());
        await from.PutPicturesAsync(20, 100_000);
        var before = await from.EverythingAsync();
        var changed = 0;

        await setUp.Run(path => new WatchedFile(path, async length =>
        {
            if (length >= whenWritten && Interlocked.Exchange(ref changed, 1) == 0)
            {
                await from.RunAsync("DELETE FROM recipevault.documents WHERE id IN ('r-1', 'photo-00000', 'photo-00019')");
                await from.PutAsync("user-pictures", "photo-00018", "{\"changed\":true}");
                await from.PutAsync("user-0", "new");
                await from.PutAsync("user-z", "new");
            }
        })).RunAsync(default);

        Assert.Equal(1, changed);
        Assert.NotEqual(before, await from.EverythingAsync());
        await RestoreAsync(Assert.Single(setUp.Backups), to.Admin);
        Assert.Equal(before, await to.EverythingAsync());

        // And the next day it is in one.
        await setUp.NextDayAsync();
        Assert.Equal(2, setUp.Backups.Count);
    }

    [Fact]
    public async Task A_backup_may_take_longer_than_the_apps_role_gives_a_transaction()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await from.PutPicturesAsync(3, 100_000);
        await from.RunAsync($"ALTER ROLE recipevault_app IN DATABASE {from.Name} SET transaction_timeout = '300ms'");

        await setUp.Run(path => new WatchedFile(path, _ => Task.Delay(200))).RunAsync(default);

        Assert.Single(setUp.Backups);
    }

    /// <summary>The last of the file is written when all has been read, and until then the transaction does nothing.</summary>
    [Fact]
    public async Task A_slow_disk_may_take_longer_than_the_apps_role_lets_a_transaction_be_idle()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await from.PutAsync("user-1", "r-1");
        await from.RunAsync($"ALTER ROLE recipevault_app IN DATABASE {from.Name} SET idle_in_transaction_session_timeout = '200ms'");

        await setUp.Run(path => new WatchedFile(path, _ => Task.Delay(600))).RunAsync(default);

        Assert.Single(setUp.Backups);
    }

    [Fact]
    public async Task A_database_that_holds_anything_is_left_as_it_is()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await from.PutAsync("user-1", "r-1");
        await to.PutAsync("user-9", "already-here");
        var before = await to.EverythingAsync();
        await setUp.Run().RunAsync(default);

        var refused = await Assert.ThrowsAsync<BackupException>(() => RestoreAsync(setUp.Backups[0], to.Admin));

        Assert.Equal(BackupProblem.NotEmpty, refused.Problem);
        Assert.Equal(before, await to.EverythingAsync());
    }

    [Fact]
    public async Task A_damaged_backup_or_a_wrong_key_restores_nothing()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await from.PutPicturesAsync(5, 100_000);
        await setUp.Run().RunAsync(default);
        var file = setUp.Backups[0];

        var wrongKey = await Assert.ThrowsAsync<BackupException>(() => RestoreAsync(file, to.Admin, TestKeys.Other));
        var bytes = await File.ReadAllBytesAsync(file);
        bytes[^30] ^= 1;
        await File.WriteAllBytesAsync(file, bytes);
        var damaged = await Assert.ThrowsAsync<BackupException>(() => RestoreAsync(file, to.Admin));

        Assert.Equal((BackupProblem.WrongKey, BackupProblem.Damaged), (wrongKey.Problem, damaged.Problem));
        Assert.Equal("", await to.EverythingAsync());
    }

    [Fact]
    public async Task A_restore_that_gives_something_else_is_undone()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await from.PutAsync("user-1", "r-1");
        await setUp.Run().RunAsync(default);
        await to.RunAsync(
            """
            CREATE FUNCTION public.change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.body := '{"other":1}'; RETURN NEW; END $$;
            CREATE TRIGGER change BEFORE INSERT ON recipevault.documents FOR EACH ROW EXECUTE FUNCTION public.change();
            """);

        var refused = await Assert.ThrowsAsync<BackupException>(() => RestoreAsync(setUp.Backups[0], to.Admin));

        Assert.Equal(BackupProblem.Different, refused.Problem);
        Assert.Equal("", await to.EverythingAsync());
    }

    [Fact]
    public async Task A_connection_goes_back_to_the_pool_with_the_time_limit_of_the_apps_role_and_without_the_lock()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await from.PutAsync("user-1", "r-1");

        await setUp.Run().RunAsync(default);

        await using var locks = from.Admin.CreateCommand(
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())");
        Assert.Equal(0L, await locks.ExecuteScalarAsync());
        await using var limit = from.Source.CreateCommand("SELECT current_setting('transaction_timeout')");
        Assert.Equal("1min", await limit.ExecuteScalarAsync());
        await using var idle = from.Source.CreateCommand("SELECT current_setting('idle_in_transaction_session_timeout')");
        Assert.Equal("30s", await idle.ExecuteScalarAsync());
    }
}
