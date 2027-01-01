using System.Net.Sockets;
using System.Security.Cryptography;
using Npgsql;
using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>A restore that something happens to: it fails with the cause, and the database is as it was.</summary>
[Collection(PostgresCollection.Name)]
public sealed class BackupRestoreFaultTests(PostgresFixture fixture)
{
    private const string DiskFull = "53100";
    private const string LockNotAvailable = "55P03";

    /// <summary>Holds every document of a restore up until somebody lets go of a lock. Others may write.</summary>
    private const string WaitForTheTest =
        "IF NEW.partition <> 'another-writer' THEN PERFORM pg_advisory_xact_lock(4711); END IF;";

    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    private static async Task RestoreAsync(string file, NpgsqlDataSource target, CancellationToken cancellationToken = default)
    {
        await using var backup = await BackupFile.OpenAsync(file, TestKeys.Private, cancellationToken);
        await BackupRestore.RunAsync(backup, target, cancellationToken);
    }

    /// <summary>Runs <paramref name="what"/> in the database for each document before it is stored.</summary>
    private static Task OnEachDocumentAsync(BackupDatabase database, string what) => database.RunAsync(
        $"""
        CREATE FUNCTION public.test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN {what} RETURN NEW; END $$;
        CREATE TRIGGER test BEFORE INSERT ON recipevault.documents FOR EACH ROW EXECUTE FUNCTION public.test();
        """);

    /// <summary>More than fits into the buffers on the way, so that the restore is still sending.</summary>
    private static async Task<string> LargeBackupAsync(BackupDatabase from, BackupSetUp setUp)
    {
        await from.PutPicturesAsync(30, 1_000_000);
        await setUp.Run().RunAsync(default);
        return Assert.Single(setUp.Backups);
    }

    private static async Task<NpgsqlConnection> HoldUpAsync(BackupDatabase database)
    {
        await OnEachDocumentAsync(database, WaitForTheTest);
        var holder = await database.Admin.OpenConnectionAsync();
        await BackupSql.RunAsync(holder, "SELECT pg_advisory_lock(4711)", default);
        return holder;
    }

    private static Task LetGoAsync(NpgsqlConnection holder) => BackupSql.RunAsync(holder, "SELECT pg_advisory_unlock(4711)", default);

    /// <summary>The server's process of the restore, once it is held up.</summary>
    private static async Task<int> HeldUpAsync(BackupDatabase database)
    {
        var deadline = DateTime.UtcNow + Patience;
        while (DateTime.UtcNow < deadline)
        {
            await using var command = database.Admin.CreateCommand(
                "SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())");
            if (await command.ExecuteScalarAsync() is int pid)
            {
                return pid;
            }

            await Task.Delay(50);
        }

        throw new TimeoutException("The restore never got to the first document.");
    }

    [Fact]
    public async Task One_that_is_stopped_while_it_sends_says_so_and_leaves_nothing()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        var file = await LargeBackupAsync(from, setUp);
        await using var holder = await HoldUpAsync(to);
        using var stop = new CancellationTokenSource();

        var restore = RestoreAsync(file, to.Admin, stop.Token);
        await HeldUpAsync(to);
        await Task.Delay(500);
        await stop.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => restore.WaitAsync(Patience));
        await LetGoAsync(holder);
        Assert.Equal("", await to.EverythingAsync());
    }

    [Fact]
    public async Task One_that_loses_its_connection_says_so_and_leaves_nothing()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        var file = await LargeBackupAsync(from, setUp);
        await using var holder = await HoldUpAsync(to);

        var restore = RestoreAsync(file, to.Admin);
        await to.RunAsync($"SELECT pg_terminate_backend({await HeldUpAsync(to)})");

        // What the restore tool knows as a lost connection.
        var error = await Assert.ThrowsAnyAsync<Exception>(() => restore.WaitAsync(Patience));
        Assert.True(error is NpgsqlException or IOException { InnerException: SocketException }, error.ToString());
        await LetGoAsync(holder);
        Assert.Equal("", await to.EverythingAsync());
    }

    [Fact]
    public async Task A_database_that_gets_full_says_so_and_holds_nothing()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        var file = await LargeBackupAsync(from, setUp);
        await OnEachDocumentAsync(to, $"RAISE EXCEPTION 'full' USING ERRCODE = '{DiskFull}';");

        var error = await Assert.ThrowsAsync<PostgresException>(() => RestoreAsync(file, to.Admin).WaitAsync(Patience));

        Assert.Equal(DiskFull, error.SqlState);
        Assert.Equal("", await to.EverythingAsync());
    }

    [Fact]
    public async Task A_connection_lost_during_the_commit_is_told_as_maybe_done()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await from.PutAsync("user-1", "r-1");
        await setUp.Run().RunAsync(default);
        await to.RunAsync(
            """
            CREATE FUNCTION public.test() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); PERFORM pg_sleep(5); RETURN NULL; END $$;
            CREATE CONSTRAINT TRIGGER test AFTER INSERT ON recipevault.documents
                DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.test();
            """);

        var error = await Assert.ThrowsAsync<BackupException>(() => RestoreAsync(setUp.Backups[0], to.Admin));

        Assert.Equal(BackupProblem.MayBeDone, error.Problem);
        Assert.DoesNotContain("Nothing", error.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Nobody_else_can_write_while_it_runs()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await from.PutAsync("user-1", "r-1");
        await setUp.Run().RunAsync(default);
        await using var holder = await HoldUpAsync(to);

        var restore = RestoreAsync(setUp.Backups[0], to.Admin);
        await HeldUpAsync(to);
        var refused = await Assert.ThrowsAsync<PostgresException>(() => to.RunAsync(
            """
            SET lock_timeout = '500ms';
            INSERT INTO recipevault.documents (partition, id, doc_type, body, sort_key, version, updated_at)
            VALUES ('another-writer', 'r-9', 'recipe', '{}', '', '"1"', now());
            """));
        await LetGoAsync(holder);
        await restore.WaitAsync(Patience);

        Assert.Equal(LockNotAvailable, refused.SqlState);
        Assert.Equal(await from.EverythingAsync(), await to.EverythingAsync());
    }

    /// <summary>The counts, the sizes and the versions are all as they were, so only the comparison of the bytes can tell.</summary>
    [Fact]
    public async Task A_change_of_the_same_size_is_found_and_undone()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await from.PutAsync("user-1", "r-1", """{"n":1}""");
        await setUp.Run().RunAsync(default);
        await OnEachDocumentAsync(to, """NEW.body := '{"n":2}';""");

        var refused = await Assert.ThrowsAsync<BackupException>(() => RestoreAsync(setUp.Backups[0], to.Admin));

        Assert.Equal(BackupProblem.Different, refused.Problem);
        Assert.Equal("", await to.EverythingAsync());
    }

    [Fact]
    public async Task It_has_no_time_limit_of_the_servers()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await from.PutAsync("user-1", "r-1");
        await setUp.Run().RunAsync(default);
        await OnEachDocumentAsync(
            to,
            """
            IF current_setting('transaction_timeout') <> '0' OR current_setting('idle_in_transaction_session_timeout') <> '0'
                THEN RAISE EXCEPTION 'there is a limit'; END IF;
            """);

        // As the app's role, which has both.
        await RestoreAsync(setUp.Backups[0], to.Source);

        Assert.Equal(await from.EverythingAsync(), await to.EverythingAsync());
    }

    /// <summary>As from a server that works the fingerprint out in another way: the same documents, and another number.</summary>
    [Fact]
    public async Task Another_fingerprint_for_the_same_bytes_is_told_and_not_undone()
    {
        await using var from = await BackupDatabase.CreateAsync(fixture);
        await using var to = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(from.Source);
        await from.PutAsync("user-1", "r-1");
        await setUp.Run().RunAsync(default);
        var other = Path.Combine(setUp.Folder, "other" + BackupFolder.Ending);
        await CopyWithAsync(setUp.Backups[0], other, header => header with { Fingerprint = "another" });

        await using var backup = await BackupFile.OpenAsync(other, TestKeys.Private, default);
        var stored = await BackupRestore.RunAsync(backup, to.Admin, default);

        Assert.NotEqual(TableSummary.Of(backup.Header), stored);
        Assert.True(await BackupRestore.HoldsAsync(to.Admin, stored, default));
        Assert.Equal(await from.EverythingAsync(), await to.EverythingAsync());

        // Another count is not a matter of how it is worked out.
        await to.RunAsync("DELETE FROM recipevault.documents");
        var count = Path.Combine(setUp.Folder, "count" + BackupFolder.Ending);
        await CopyWithAsync(other, count, header => header with { Documents = 2 });
        var refused = await Assert.ThrowsAsync<BackupException>(() => RestoreAsync(count, to.Admin));
        Assert.Equal(BackupProblem.Different, refused.Problem);
    }

    private static async Task CopyWithAsync(string file, string copy, Func<BackupHeader, BackupHeader> change)
    {
        await using var backup = await BackupFile.OpenAsync(file, TestKeys.Private, default);
        using var documents = new MemoryStream();
        await backup.ReadAsync(documents, default);
        documents.Position = 0;
        using var key = BackupPublicKey.Parse(BackupPublicKey.Export(TestKeys.Private));
        var fileKey = RandomNumberGenerator.GetBytes(ChunkCipher.KeyBytes);
        await using var made = BackupFolder.CreateFile(copy);
        var preamble = await BackupPreamble.WriteAsync(made, change(backup.Header), key.Wrap(fileKey), default);
        await BackupPayload.WriteAsync(documents, made, fileKey, preamble, long.MaxValue, default);
    }
}
