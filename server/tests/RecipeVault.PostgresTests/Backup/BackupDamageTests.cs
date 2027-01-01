using System.Buffers.Binary;
using System.Security.Cryptography;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>
/// What a damaged, half copied or locked file, a link, or a clock that is a little off does to the others, seen
/// without the key. Needs no database.
/// </summary>
public sealed class BackupDamageTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2027, 6, 30, 12, 0, 0, TimeSpan.Zero);

    private readonly string _disk = Directory.CreateTempSubdirectory("rv-damage-").FullName;
    private readonly FakeTimeProvider _clock = new(Now);
    private readonly KeptLog _log = new();
    private readonly BackupOptions _options = new();

    public BackupDamageTests() => Directory.CreateDirectory(Folder);

    private string Folder => Path.Combine(_disk, _options.Folder);

    private string[] Names => [.. Directory.GetFiles(Folder).Select(file => Path.GetFileName(file)).Order(StringComparer.Ordinal)];

    public void Dispose() => Directory.Delete(_disk, recursive: true);

    private Task<BackupListing> ListAsync() => new BackupFolder(_disk, Folder).ListAsync(_clock.GetUtcNow(), default);

    private Task SweepAsync() =>
        new BackupSweep(_options, _disk, _clock, new BackupStatus(BackupReport.Pending), _log.For<BackupSweep>()).RunAsync(default);

    /// <summary>A whole backup of made-up bytes, in four chunks and the end mark. The file's own date is the same.</summary>
    private async Task<string> AddAsync(string name, double daysOld)
    {
        using var key = BackupPublicKey.Parse(BackupPublicKey.Export(TestKeys.Private));
        var fileKey = RandomNumberGenerator.GetBytes(ChunkCipher.KeyBytes);
        var path = Path.Combine(Folder, name);
        var madeAt = Now.AddDays(-daysOld);
        await using (var file = BackupFolder.CreateFile(path))
        {
            var preamble = await BackupPreamble.WriteAsync(file, new BackupHeader(madeAt, 3, 200_000, "1", key.Id), key.Wrap(fileKey), default);
            await BackupPayload.WriteAsync(
                new MemoryStream(RandomNumberGenerator.GetBytes(200_000)), file, fileKey, preamble, long.MaxValue, default);
        }

        File.SetLastWriteTimeUtc(path, madeAt.UtcDateTime);
        return path;
    }

    private static async Task ChangeAsync(string path, Func<byte[], byte[]> change)
    {
        var date = File.GetLastWriteTimeUtc(path);
        await File.WriteAllBytesAsync(path, change(await File.ReadAllBytesAsync(path)));
        File.SetLastWriteTimeUtc(path, date);
    }

    /// <summary>Where each chunk starts. The last one is the end mark.</summary>
    private static List<int> Chunks(byte[] file)
    {
        var at = 9;
        at += 4 + BinaryPrimitives.ReadInt32LittleEndian(file.AsSpan(at));
        at += 4 + BinaryPrimitives.ReadInt32LittleEndian(file.AsSpan(at));
        var starts = new List<int>();
        while (at < file.Length)
        {
            starts.Add(at);
            at += ChunkCipher.FrameBytes + BinaryPrimitives.ReadInt32LittleEndian(file.AsSpan(at + 1)) + ChunkCipher.TagBytes;
        }

        return starts;
    }

    [Fact]
    public async Task A_file_cut_off_anywhere_or_made_longer_is_no_backup()
    {
        var whole = await File.ReadAllBytesAsync(await AddAsync("whole.rvbackup", 1));
        var starts = Chunks(whole);
        Assert.Equal(5, starts.Count);
        int[] lengths = [.. starts.SelectMany(at => new[] { at - 1, at, at + 1, at + 5, at + 6 }), whole.Length - 1, whole.Length + 1];

        foreach (var length in lengths)
        {
            var changed = whole;
            Array.Resize(ref changed, length);
            await File.WriteAllBytesAsync(Path.Combine(Folder, $"cut-{length}.rvbackup"), changed);
        }

        var listing = await ListAsync();
        Assert.Equal("whole.rvbackup", Path.GetFileName(Assert.Single(listing.Backups).Path));
        Assert.Equal(lengths.Length, listing.Unreadable.Count);
    }

    /// <summary>As a download that first takes all the room it needs.</summary>
    [Fact]
    public async Task A_file_of_the_right_length_that_ends_in_nothing_is_no_backup()
    {
        var path = await AddAsync("half.rvbackup", 1);
        await ChangeAsync(path, bytes => [.. bytes[..(bytes.Length / 2)], .. new byte[bytes.Length - (bytes.Length / 2)]]);

        Assert.Equal([path], (await ListAsync()).Unreadable);
    }

    /// <summary>The limit of what can be told without the key, which the guide and the tool say too.</summary>
    [Fact]
    public async Task One_changed_byte_in_the_middle_is_found_only_with_the_key()
    {
        var path = await AddAsync("flipped.rvbackup", 1);
        await ChangeAsync(path, bytes =>
        {
            bytes[bytes.Length / 2] ^= 1;
            return bytes;
        });

        Assert.Single((await ListAsync()).Backups);
        await using var backup = await BackupFile.OpenAsync(path, TestKeys.Private, default);
        await Assert.ThrowsAsync<BackupException>(() => backup.ReadAsync(Stream.Null, default));
    }

    [Fact]
    public async Task One_that_was_found_whole_is_looked_at_again_when_it_has_changed()
    {
        var path = await AddAsync("one.rvbackup", 1);
        Assert.Single((await ListAsync()).Backups);
        Assert.Single((await ListAsync()).Backups);

        await File.WriteAllBytesAsync(path, (await File.ReadAllBytesAsync(path))[..^1]);

        Assert.Empty((await ListAsync()).Backups);
    }

    [Fact]
    public async Task A_cut_off_newest_does_not_let_age_delete_the_last_whole_one()
    {
        await AddAsync("a-older.rvbackup", 60);
        await AddAsync("b-whole.rvbackup", 50);
        await ChangeAsync(await AddAsync("c-cut-off.rvbackup", 2), bytes => bytes[..^100]);

        await SweepAsync();

        Assert.Equal(["b-whole.rvbackup", "c-cut-off.rvbackup"], Names);
    }

    [Fact]
    public async Task One_file_that_cannot_be_opened_stops_neither_the_list_nor_the_sweep()
    {
        await AddAsync("a-too-old.rvbackup", 40);
        var locked = await AddAsync("b-locked.rvbackup", 35);
        await AddAsync("c-newest.rvbackup", 1);
        await using (new FileStream(locked, FileMode.Open, FileAccess.Read, FileShare.None))
        {
            var listing = await ListAsync();
            Assert.Equal(new UnopenedFile(locked, "IOException"), Assert.Single(listing.Unopened));
            Assert.Equal(2, listing.Backups.Count);

            await SweepAsync();
        }

        Assert.DoesNotContain("a-too-old.rvbackup", Names);
        Assert.Contains("c-newest.rvbackup", Names);
        Assert.Contains("A file in the backup folder could not be opened (IOException)", _log.All, StringComparison.Ordinal);
        Assert.DoesNotContain(_disk, _log.All, StringComparison.Ordinal);

        await SweepAsync();
        Assert.Equal(["c-newest.rvbackup"], Names);
    }

    /// <summary>It may be the only good one, and nobody can tell.</summary>
    [Fact]
    public async Task One_that_cannot_be_opened_stays_when_there_is_no_other()
    {
        var locked = await AddAsync("only.rvbackup", 50);
        await using (new FileStream(locked, FileMode.Open, FileAccess.Read, FileShare.Delete))
        {
            // On other systems this lets others read; there it is then simply the newest, which stays too.
            await SweepAsync();
        }

        Assert.Equal(["only.rvbackup"], Names);
    }

    [Theory]
    [InlineData(59, 1, 0)]
    [InlineData(61, 0, 1)]
    public async Task A_clock_that_is_up_to_an_hour_behind_another_still_counts_its_backup(int minutes, int counted, int fromLater)
    {
        await AddAsync("one.rvbackup", 0);
        _clock.SetUtcNow(Now.AddDays(1));
        var listing = await new BackupFolder(_disk, Folder).ListAsync(Now.AddMinutes(-minutes), default);

        Assert.Equal((counted, fromLater), (listing.Backups.Count, listing.FromLater));
    }

    /// <summary>Otherwise it would read and delete on behind an app that is gone.</summary>
    [Fact]
    public async Task A_sweep_ends_with_the_app_and_none_begins_after_it()
    {
        for (var i = 0; i < 40; i++)
        {
            await AddAsync($"{i:D2}.rvbackup", i / 10.0);
        }

        var sweep = new BackupSweep(_options, _disk, _clock, new BackupStatus(BackupReport.Pending), _log.For<BackupSweep>());
        var housekeeping = new BackupHousekeeping(sweep, renewal: null, _clock, _log.For<BackupHousekeeping>());
        housekeeping.AfterRequest();
        var running = housekeeping.Running;
        await housekeeping.DisposeAsync();

        Assert.True(running.IsCompletedSuccessfully);
        Assert.Empty(_log.Entries);
        await housekeeping.DisposeAsync();
        housekeeping.Dispose();
        _clock.Advance(TimeSpan.FromDays(1));
        housekeeping.AfterRequest();
        Assert.Same(running, housekeeping.Running);
    }

    [Fact]
    public async Task Neither_a_sweep_nor_a_run_follows_a_link()
    {
        await AddAsync("old.rvbackup", 60);
        await AddAsync("new.rvbackup", 1);
        var real = Folder;
        _options.Folder = "link";
        BackupRulesTests.MakeLink(Folder, real);
        try
        {
            var swept = await Assert.ThrowsAsync<BackupException>(SweepAsync);
            var prepared = Assert.Throws<BackupException>(() => new BackupFolder(_disk, Path.Combine(Folder, "below")).Prepare());

            Assert.Equal((BackupProblem.Settings, BackupProblem.Settings), (swept.Problem, prepared.Problem));
            Assert.Equal(2, Directory.GetFileSystemEntries(real).Length);
        }
        finally
        {
            Directory.Delete(Folder);
        }
    }

    [Theory]
    [InlineData("Cosmos")]
    [InlineData("LocalFile")]
    public async Task With_another_database_old_backups_still_go_at_their_age(string provider)
    {
        await AddAsync("old.rvbackup", 31);
        await AddAsync("new.rvbackup", 20);

        var (status, _) = await RequestWithAsync(provider, _disk);

        Assert.Equal(["new.rvbackup"], Names);
        Assert.Equal("off", status.Current.ToHeader(Now));
    }

    /// <summary>Only what depends on the setting stops: the age does not depend on how many are kept.</summary>
    [Theory]
    [InlineData("Backup:Keep", "new.rvbackup")]
    [InlineData("Backup:MaxAgeDays", "new.rvbackup old.rvbackup")]
    public async Task A_setting_that_is_no_number_is_named_and_deletes_nothing_by_a_guess(string setting, string left)
    {
        await AddAsync("old.rvbackup", 31);
        await AddAsync("new.rvbackup", 20);

        var (status, _) = await RequestWithAsync("Cosmos", _disk, (setting, "SECRET"));

        Assert.Equal(left.Split(' '), Names);
        Assert.Equal("off", status.Current.ToHeader(Now));
        Assert.Contains($"The setting {setting} is not a whole number", _log.All, StringComparison.Ordinal);
        Assert.DoesNotContain("SECRET", _log.All, StringComparison.Ordinal);
    }

    /// <summary>A property that the reader forgot would keep its default without a word.</summary>
    [Fact]
    public void Every_setting_is_read()
    {
        var settings = typeof(BackupOptions).GetProperties().ToDictionary(
            property => $"Backup:{property.Name}", property => property.PropertyType == typeof(int) ? " 12345 " : property.Name);

        var options = BackupOptionsReader.Read(new ConfigurationBuilder().AddInMemoryCollection(settings!).Build(), out var notNumbers);

        Assert.Empty(notNumbers);
        Assert.All(typeof(BackupOptions).GetProperties(), property =>
            Assert.Equal(property.PropertyType == typeof(int) ? 12345 : property.Name, property.GetValue(options)));
        Assert.Equivalent(new BackupOptions(), BackupOptionsReader.Read(new ConfigurationBuilder().Build(), out _));
    }

    [Fact]
    public async Task With_another_database_and_no_backup_folder_nothing_is_made_or_looked_for_again_that_day()
    {
        Directory.Delete(Folder);

        var (_, housekeeping) = await RequestWithAsync("Cosmos", _disk);
        var looked = housekeeping.Running;
        _clock.Advance(TimeSpan.FromHours(11));
        housekeeping.AfterRequest();
        Assert.Same(looked, housekeeping.Running);
        Assert.Empty(Directory.GetFileSystemEntries(_disk));

        var (_, without) = await RequestWithAsync("Cosmos", disk: null);
        Assert.Same(Task.CompletedTask, without.Running);
    }

    /// <summary>The app's own registration, and one request. Nothing of it asks Cosmos DB for anything.</summary>
    private async Task<(BackupStatus Status, BackupHousekeeping Housekeeping)> RequestWithAsync(
        string provider, string? disk, params (string Name, string Value)[] more)
    {
        var settings = new Dictionary<string, string?>
        {
            ["Database:Provider"] = provider, ["Cosmos:Endpoint"] = "https://made-up.invalid/", ["Backup:DiskRoot"] = disk,
        };
        foreach (var (name, value) in more)
        {
            settings[name] = value;
        }

        await using var app = new ServiceCollection()
            .AddSingleton<IConfiguration>(new ConfigurationBuilder().AddInMemoryCollection(settings).Build())
            .AddSingleton<TimeProvider>(_clock)
            .AddSingleton(_log.For<BackupHousekeeping>())
            .AddInfrastructure(Path.Combine(_disk, "not-used.json"))
            .BuildServiceProvider();
        var housekeeping = app.GetRequiredService<BackupHousekeeping>();
        housekeeping.AfterRequest();
        await housekeeping.Running.WaitAsync(TimeSpan.FromSeconds(30));
        return (app.GetRequiredService<BackupStatus>(), housekeeping);
    }
}
