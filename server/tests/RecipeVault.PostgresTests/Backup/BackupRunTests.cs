using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>When a backup is made and when not, and what a run that goes wrong leaves behind.</summary>
[Collection(PostgresCollection.Name)]
public sealed class BackupRunTests(PostgresFixture fixture)
{
    private async Task<(BackupDatabase Database, BackupSetUp SetUp)> StartAsync(int pictures = 0)
    {
        var database = await BackupDatabase.CreateAsync(fixture);
        await database.PutAsync("user-1", "r-1");
        await database.PutPicturesAsync(pictures, 100_000);
        return (database, new BackupSetUp(database.Source));
    }

    [Fact]
    public async Task One_a_day_and_only_when_something_was_stored_changed_or_deleted()
    {
        var (database, setUp) = await StartAsync();
        await using var _ = database;
        using var __ = setUp;

        var next = await setUp.Run().RunAsync(default);
        Assert.Equal(setUp.Clock.GetUtcNow().UtcDateTime.Date.AddDays(1), next.UtcDateTime);
        await database.PutAsync("user-1", "r-2");
        await setUp.Run().RunAsync(default);
        Assert.Single(setUp.Backups);

        await setUp.NextDayAsync();
        Assert.Equal(2, setUp.Backups.Count);

        await setUp.NextDayAsync();
        Assert.Equal(2, setUp.Backups.Count);
        Assert.Equal(setUp.Clock.GetUtcNow(), setUp.Status.Current.CheckedAt);
        Assert.Equal(setUp.Clock.GetUtcNow().AddDays(-1), setUp.Status.Current.LastGoodAt);

        await database.PutAsync("user-1", "r-1", "{\"changed\":1}");
        await setUp.NextDayAsync();
        Assert.Equal(3, setUp.Backups.Count);

        await database.RunAsync("DELETE FROM recipevault.documents WHERE id = 'r-2'");
        await setUp.NextDayAsync();
        Assert.Equal(4, setUp.Backups.Count);
    }

    [Fact]
    public async Task A_new_key_gets_a_backup_at_once_though_nothing_changed()
    {
        var (database, setUp) = await StartAsync();
        await using var _ = database;
        using var __ = setUp;
        await setUp.Run().RunAsync(default);

        setUp.Clock.Advance(TimeSpan.FromMinutes(1));
        setUp.Options.PublicKey = BackupPublicKey.Export(TestKeys.Other);
        await setUp.Run().RunAsync(default);

        Assert.Equal(2, setUp.Backups.Count);
        await using var backup = await BackupFile.OpenAsync(setUp.Backups[1], TestKeys.Other, default);
    }

    /// <summary>
    /// Another instance, which was started with another key. With the same key it makes none, as the tests below show.
    /// </summary>
    [Fact]
    public async Task Backups_of_the_same_second_get_names_of_their_own_and_none_is_written_over()
    {
        var (database, setUp) = await StartAsync();
        await using var _ = database;
        using var __ = setUp;
        await setUp.Run().RunAsync(default);
        var first = Assert.Single(setUp.Backups);
        var before = await File.ReadAllBytesAsync(first);
        using var other = new BackupSetUp(database.Source, setUp.Disk, ownsDisk: false);
        other.Clock.SetUtcNow(setUp.Clock.GetUtcNow().AddMilliseconds(1));
        other.Options.PublicKey = BackupPublicKey.Export(TestKeys.Other);

        await other.Run().RunAsync(default);

        Assert.Equal(before, await File.ReadAllBytesAsync(first));
        var second = Assert.Single(setUp.Backups, file => file != first);
        Assert.Equal(Path.GetFileNameWithoutExtension(first) + "-2", Path.GetFileNameWithoutExtension(second));
        Assert.Equal(BackupReport.Ok, other.Status.Current.Outcome);
        Assert.Empty(setUp.Partials);
        await using var backup = await BackupFile.OpenAsync(second, TestKeys.Other, default);
    }

    [Fact]
    public async Task What_has_expired_is_purged_first()
    {
        var (database, setUp) = await StartAsync();
        await using var _ = database;
        using var __ = setUp;
        await database.PutAsync("user-1", "expired", expiresAt: setUp.Clock.GetUtcNow().AddMinutes(-1));
        await database.PutAsync("user-1", "expires-later", expiresAt: setUp.Clock.GetUtcNow().AddMinutes(1));

        await setUp.Run().RunAsync(default);

        await using var backup = await BackupFile.OpenAsync(setUp.Backups[0], TestKeys.Private, default);
        Assert.Equal(2, backup.Header.Documents);
    }

    [Fact]
    public async Task Two_at_once_make_one()
    {
        var (database, setUp) = await StartAsync(pictures: 5);
        await using var _ = database;
        using var __ = setUp;
        var begun = new TaskCompletionSource();
        var goOn = new TaskCompletionSource();
        var first = setUp.Run(path => new WatchedFile(path, _ =>
        {
            begun.TrySetResult();
            return goOn.Task;
        })).RunAsync(default);
        await begun.Task.WaitAsync(TimeSpan.FromSeconds(30));

        var second = await setUp.Run().RunAsync(default);

        Assert.Equal(setUp.Clock.GetUtcNow().AddHours(1), second);

        // Stopped by the lock, and not taken for the failure that the first one's mark on the disk looks like.
        Assert.Equal(BackupReport.Pending, setUp.Status.Current.Outcome);
        Assert.Empty(setUp.Backups);
        Assert.Single(setUp.Partials);
        goOn.SetResult();
        await first;
        await setUp.Run().RunAsync(default);
        Assert.Single(setUp.Backups);
        Assert.Empty(setUp.Partials);
    }

    [Fact]
    public async Task Many_at_the_same_moment_make_one()
    {
        var (database, setUp) = await StartAsync(pictures: 5);
        await using var _ = database;
        using var __ = setUp;

        await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(() => setUp.Run().RunAsync(default))));

        Assert.Single(setUp.Backups);
        Assert.Empty(setUp.Partials);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(300_000)]
    public async Task A_full_disk_leaves_nothing_and_it_is_not_tried_again_at_once(int room)
    {
        var (database, setUp) = await StartAsync(pictures: 5);
        await using var _ = database;
        using var __ = setUp;
        Stream FullDisk(string path) => new WatchedFile(path, length => length >= room ? throw new IOException("SECRET-PATH", 28) : Task.CompletedTask);

        await Assert.ThrowsAsync<IOException>(() => setUp.Run(FullDisk).RunAsync(default));

        Assert.Empty(setUp.Backups);
        Assert.Empty(setUp.Partials);

        // Each failure in a row makes the next try come later, also for an app that starts anew each time.
        Assert.Equal(setUp.Clock.GetUtcNow().AddHours(1), await setUp.Run().RunAsync(default));
        Assert.Equal(BackupReport.Failed, setUp.Status.Current.Outcome);
        setUp.Clock.Advance(TimeSpan.FromHours(1));
        await Assert.ThrowsAsync<IOException>(() => setUp.Run(FullDisk).RunAsync(default));
        Assert.Equal(setUp.Clock.GetUtcNow().AddHours(4), await setUp.Run().RunAsync(default));

        setUp.Clock.Advance(TimeSpan.FromHours(4));
        await setUp.Run().RunAsync(default);
        Assert.Single(setUp.Backups);
        Assert.Equal(BackupReport.Ok, setUp.Status.Current.Outcome);
    }

    [Fact]
    public async Task A_stop_halfway_leaves_nothing_and_frees_the_lock()
    {
        var (database, setUp) = await StartAsync(pictures: 10);
        await using var _ = database;
        using var __ = setUp;
        using var stop = new CancellationTokenSource();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => setUp.Run(path => new WatchedFile(
            path, length => length > 400_000 ? stop.CancelAsync() : Task.CompletedTask)).RunAsync(stop.Token));

        Assert.Empty(setUp.Backups);
        Assert.Empty(setUp.Partials);
        setUp.Clock.Advance(TimeSpan.FromHours(1));
        await setUp.Run().RunAsync(default);
        Assert.Single(setUp.Backups);
    }

    [Fact]
    public async Task What_a_dead_app_left_is_no_backup_even_if_whole_and_goes_when_nobody_can_be_writing_it()
    {
        var (database, setUp) = await StartAsync();
        await using var _ = database;
        using var __ = setUp;
        await setUp.Run().RunAsync(default);
        var left = Path.ChangeExtension(setUp.Backups[0], BackupFolder.PartialEnding);
        File.Move(setUp.Backups[0], left);
        File.SetLastWriteTimeUtc(left, setUp.Clock.GetUtcNow().UtcDateTime.AddMinutes(-59));

        await setUp.Run().RunAsync(default);
        Assert.Single(setUp.Backups);
        Assert.Single(setUp.Partials);

        await database.PutAsync("user-1", "r-2");
        await setUp.NextDayAsync();
        Assert.Equal(2, setUp.Backups.Count);
        Assert.Empty(setUp.Partials);
    }

    [Theory]
    [InlineData(100)]
    [InlineData(-10)]
    public async Task A_file_that_is_not_on_the_disk_as_written_gets_no_name(int damageAt)
    {
        var (database, setUp) = await StartAsync(pictures: 2);
        await using var _ = database;
        using var __ = setUp;

        var refused = await Assert.ThrowsAsync<BackupException>(
            () => setUp.Run(path => new DamagingFile(path, damageAt)).RunAsync(default));

        Assert.Equal(BackupProblem.Damaged, refused.Problem);
        Assert.Empty(setUp.Backups);
        Assert.Empty(setUp.Partials);
    }

    [Fact]
    public async Task Seven_are_kept_and_a_loss_of_recipes_is_reported_and_pushes_out_none_of_them()
    {
        var (database, setUp) = await StartAsync(pictures: 3);
        await using var _ = database;
        using var __ = setUp;
        setUp.Options.Keep = 3;
        for (var day = 0; day < 5; day++)
        {
            await database.PutAsync("user-1", $"day-{day}");
            await setUp.NextDayAsync();
        }

        var good = setUp.Backups;
        Assert.Equal(3, good.Count);

        for (var day = 0; day < 5; day++)
        {
            await database.RunAsync("DELETE FROM recipevault.documents");
            await database.PutAsync("user-1", $"left-{day}");
            await setUp.NextDayAsync();
            Assert.Equal(BackupReport.Smaller, setUp.Status.Current.Outcome);
        }

        Assert.Equal(good, setUp.Backups.Take(3));
        Assert.Equal(6, setUp.Backups.Count);
        Assert.Contains("Did recipes get lost?", setUp.Log.All, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_file_that_is_no_backup_is_counted_and_left_alone()
    {
        var (database, setUp) = await StartAsync();
        await using var _ = database;
        using var __ = setUp;
        Directory.CreateDirectory(setUp.Folder);
        var strange = Path.Combine(setUp.Folder, "strange" + BackupFolder.Ending);
        await File.WriteAllTextAsync(strange, "not a backup");

        await setUp.Run().RunAsync(default);

        Assert.Equal(2, setUp.Backups.Count);
        Assert.Contains("1 files in the backup folder are not backups", setUp.Log.All, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_newest_that_was_cut_off_is_followed_by_a_whole_one_the_same_day_and_pushes_out_nothing()
    {
        var (database, setUp) = await StartAsync();
        await using var _ = database;
        using var __ = setUp;
        await setUp.Run().RunAsync(default);
        await database.PutAsync("user-1", "r-2");
        var cut = await setUp.NextDayAsync();
        var whole = setUp.Backups[0];
        await File.WriteAllBytesAsync(cut, (await File.ReadAllBytesAsync(cut))[..^1]);
        setUp.Clock.Advance(TimeSpan.FromMinutes(1));

        await setUp.Run().RunAsync(default);

        Assert.Equal(3, setUp.Backups.Count);
        Assert.Equal([whole, cut], setUp.Backups.Take(2));
        Assert.Equal(BackupReport.Ok, setUp.Status.Current.Outcome);
    }

    [Fact]
    public async Task A_file_that_cannot_be_opened_does_not_stop_the_next_backup()
    {
        var (database, setUp) = await StartAsync();
        await using var _ = database;
        using var __ = setUp;
        await setUp.Run().RunAsync(default);
        await using (new FileStream(setUp.Backups[0], FileMode.Open, FileAccess.Read, FileShare.None))
        {
            await setUp.NextDayAsync();
        }

        Assert.Equal(2, setUp.Backups.Count);
        Assert.Equal(BackupReport.Ok, setUp.Status.Current.Outcome);
        Assert.Contains("could not be opened (IOException)", setUp.Log.All, StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_old_one_that_cannot_be_deleted_makes_the_new_one_no_failure_and_the_others_still_go()
    {
        // A file that is open can be deleted on other systems.
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var (database, setUp) = await StartAsync();
        await using var _ = database;
        using var __ = setUp;
        for (var day = 0; day < 3; day++)
        {
            await database.PutAsync("user-1", $"day-{day}");
            await setUp.NextDayAsync();
        }

        setUp.Options.Keep = 1;
        await database.PutAsync("user-1", "last");
        var inUse = setUp.Backups[1];
        await using (new FileStream(inUse, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            await setUp.NextDayAsync();
        }

        Assert.Equal(2, setUp.Backups.Count);
        Assert.Equal(inUse, setUp.Backups[0]);
        Assert.Equal("ok; age-hours=0; checked-hours-ago=0", setUp.Status.Current.ToHeader(setUp.Clock.GetUtcNow()));
        Assert.False(File.Exists(Path.Combine(setUp.Folder, BackupAttempts.FileName)));
        Assert.Contains("could not be deleted (IOException)", setUp.Log.All, StringComparison.Ordinal);

        await database.PutAsync("user-1", "after");
        await setUp.NextDayAsync();
        Assert.Single(setUp.Backups);
    }

    /// <summary>Written to as it should be, but one byte ends up different.</summary>
    private sealed class DamagingFile(string path, int at) : Stream
    {
        private readonly FileStream _file = BackupFolder.CreateFile(path);

        public override bool CanRead => false;

        public override bool CanSeek => false;

        public override bool CanWrite => true;

        public override long Length => _file.Length;

        public override long Position
        {
            get => _file.Position;
            set => throw new NotSupportedException();
        }

        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default) =>
            _file.WriteAsync(buffer, cancellationToken);

        public override async ValueTask DisposeAsync()
        {
            await _file.DisposeAsync();
            var bytes = await File.ReadAllBytesAsync(path);
            bytes[at < 0 ? bytes.Length + at : at] ^= 1;
            await File.WriteAllBytesAsync(path, bytes);
        }

        public override void Flush() => _file.Flush();

        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
