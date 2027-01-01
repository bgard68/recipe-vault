using System.Diagnostics;
using Microsoft.Extensions.Logging.Testing;
using RecipeVault.Application.Publishing;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The shared mark on a disk that fails or hangs. "Here" and "there" are two processes that run side by side
/// during a deployment: each has its own <see cref="FileChangeMark"/>, and they share the file.
/// </summary>
public sealed class FileChangeMarkFailureTests : IDisposable
{
    private static readonly DateTimeOffset Start = new(2027, 1, 1, 8, 0, 0, TimeSpan.Zero);
    private readonly string _folder = Path.Combine(Path.GetTempPath(), "rv-mark-" + Guid.NewGuid().ToString("N"));
    private readonly QuickClock _clock = new(Start);
    private readonly FakeLogger<FileChangeMark> _log = new();
    private readonly ManualResetEventSlim _hang = new(initialState: false);

    private string MarkPath => Path.Combine(_folder, "test.changed");

    private FileChangeMark Mark(MarkFile file) => new(file, _clock, _log);

    public void Dispose()
    {
        // The event is not disposed of: a call that hangs in a test may still be looking at it.
        _hang.Set();
        if (Directory.Exists(_folder))
        {
            Directory.Delete(_folder, recursive: true);
        }
    }

    [Fact]
    public void A_change_that_could_not_be_written_removes_the_file_and_so_reaches_the_other()
    {
        var disk = new FailingFile(MarkPath);
        var (here, there) = (Mark(disk), Mark(new MarkFile(MarkPath)));
        Assert.Equal(Start, here.Last());
        Assert.Equal(Start, there.Last());
        _clock.Advance(TimeSpan.FromHours(3));
        disk.RefusesWrites = true;

        here.Set();

        Assert.Null(here.Last());
        Assert.Equal(Start + TimeSpan.FromHours(3), there.Last());
    }

    /// <summary>The worst case: the other can read on, and nothing here can change the file. It must reach it later by itself.</summary>
    [Fact]
    public async Task A_change_that_could_not_be_written_at_all_is_tried_again_until_it_is()
    {
        var disk = new FailingFile(MarkPath);
        var (here, there) = (Mark(disk), Mark(new MarkFile(MarkPath)));
        Assert.Equal(Start, here.Last());
        _clock.Advance(TimeSpan.FromHours(3));
        var changedAt = _clock.GetUtcNow();
        disk.RefusesWrites = disk.RefusesRemoval = true;
        _clock.IsQuick = true;

        here.Set();
        await UsageApi.UntilAsync(() => _clock.Waits.Count >= 9);
        Assert.Null(here.Last());

        disk.RefusesWrites = false;
        await UsageApi.UntilAsync(() => here.Last() is not null);
        Assert.True(there.Last() >= changedAt);
        Assert.Equal([10, 20, 40, 80, 160, 320, 600, 600, 600], _clock.Waits.Take(9).Select(w => (int)w.TotalSeconds));

        // It is over: nothing goes on in the background.
        await Task.Delay(100);
        var waits = _clock.Waits.Count;
        await Task.Delay(200);
        Assert.Equal(waits, _clock.Waits.Count);
        Assert.Equal(1, _log.Collector.Count);
    }

    [Fact]
    public async Task Changes_while_it_is_tried_again_are_not_lost()
    {
        var disk = new FailingFile(MarkPath) { RefusesWrites = true };
        var here = Mark(disk);
        _clock.IsQuick = true;

        await Task.WhenAll(Enumerable.Range(0, 8).Select(i => Task.Run(() =>
        {
            for (var j = 0; j < 20; j++)
            {
                disk.RefusesWrites = (i + j) % 2 == 0;
                here.Set();
            }
        })));
        disk.RefusesWrites = false;

        await UsageApi.UntilAsync(() => here.Last() is not null);
    }

    /// <summary>A disk that has become read-only for everybody: nobody can tell of a change, so nobody may rely on there being none.</summary>
    [Fact]
    public void A_file_that_can_only_be_read_is_not_relied_on()
    {
        var there = Mark(new MarkFile(MarkPath));
        Assert.Equal(Start, there.Last());

        File.SetAttributes(MarkPath, FileAttributes.ReadOnly);
        try
        {
            Assert.Null(there.Last());
        }
        finally
        {
            File.SetAttributes(MarkPath, FileAttributes.Normal);
        }
    }

    /// <summary>The first use finds out, before anything is kept in memory for hours.</summary>
    [Fact]
    public void A_disk_that_forgets_what_is_written_makes_the_mark_unknown_from_the_start()
    {
        Assert.Null(Mark(new ForgetfulFile(MarkPath)).Last());
        Assert.Equal("The file that tells other instances of a change cannot be used (IOException), so the database is asked more often", _log.LatestRecord.Message);
    }

    [Theory]
    [InlineData("")]
    [InlineData("nonsense")]
    [InlineData("2027-01-01T08:00:00.0000000Z and more")]
    [InlineData("9999-99-99T99:99:99.9999999Z")]
    public void A_damaged_file_counts_as_a_change_now(string text)
    {
        var mark = Mark(new MarkFile(MarkPath));
        Assert.Equal(Start, mark.Last());
        _clock.Advance(TimeSpan.FromHours(1));
        File.WriteAllText(MarkPath, text);

        Assert.Equal(Start + TimeSpan.FromHours(1), mark.Last());
    }

    /// <summary>A delete sets the mark first. A network share that hangs must not hold it up for long, and the next one not at all.</summary>
    [Fact]
    public async Task A_disk_that_hangs_holds_up_one_call_for_two_seconds_and_the_next_not_at_all()
    {
        var disk = new FailingFile(MarkPath) { Hang = _hang };
        var mark = Mark(disk);

        var first = Stopwatch.StartNew();
        mark.Set();
        first.Stop();
        var next = Stopwatch.StartNew();
        for (var i = 0; i < 20; i++)
        {
            mark.Set();
            Assert.Null(mark.Last());
        }

        next.Stop();
        Assert.InRange(first.Elapsed, TimeSpan.FromSeconds(1.5), TimeSpan.FromSeconds(6));
        Assert.InRange(next.Elapsed, TimeSpan.Zero, TimeSpan.FromSeconds(1));
        Assert.Equal(1, disk.Writes);

        _hang.Set();
        _clock.Advance(TimeSpan.FromMinutes(1));
        await UsageApi.UntilAsync(() =>
        {
            mark.Set();
            return mark.Last() == Start + TimeSpan.FromMinutes(1);
        });
    }

    [Fact]
    public async Task Many_requests_at_once_on_a_disk_that_hangs_are_all_let_go()
    {
        var mark = Mark(new FailingFile(MarkPath) { Hang = _hang });
        var upkeep = new PublicRecipeUpkeep(mark, TimeSpan.FromHours(12));
        var time = Stopwatch.StartNew();

        var kept = await Task.WhenAll(Enumerable.Range(0, 50).Select(_ => Task.Factory.StartNew(
            () => upkeep.MayKeep(Start, Start), CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default)));

        Assert.All(kept, Assert.False);
        Assert.InRange(time.Elapsed, TimeSpan.Zero, TimeSpan.FromSeconds(8));
    }

    private sealed class FailingFile(string path) : MarkFile(path)
    {
        private int _writes;

        public volatile bool RefusesWrites;
        public volatile bool RefusesRemoval;

        public ManualResetEventSlim? Hang { get; init; }

        public int Writes => Volatile.Read(ref _writes);

        public override void Write(DateTimeOffset time)
        {
            Interlocked.Increment(ref _writes);
            Hang?.Wait();
            if (RefusesWrites)
            {
                throw new UnauthorizedAccessException("secret-path");
            }

            base.Write(time);
        }

        public override void Remove()
        {
            if (RefusesRemoval)
            {
                throw new IOException("secret-path");
            }

            base.Remove();
        }
    }

    private sealed class ForgetfulFile(string path) : MarkFile(path)
    {
        public override DateTimeOffset? Read() => DateTimeOffset.UnixEpoch;
    }

    /// <summary>Stands still unless it is moved. When quick, every wait is over at once; remembers how long each should have been.</summary>
    private sealed class QuickClock(DateTimeOffset now) : TimeProvider
    {
        private readonly List<TimeSpan> _waits = [];
        private long _ticks = now.UtcTicks;

        public volatile bool IsQuick;

        public IReadOnlyList<TimeSpan> Waits
        {
            get
            {
                lock (_waits)
                {
                    return [.. _waits];
                }
            }
        }

        public override DateTimeOffset GetUtcNow() => new(Interlocked.Read(ref _ticks), TimeSpan.Zero);

        public void Advance(TimeSpan by) => Interlocked.Add(ref _ticks, by.Ticks);

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            lock (_waits)
            {
                _waits.Add(dueTime);
            }

            return base.CreateTimer(callback, state, IsQuick ? TimeSpan.FromMilliseconds(1) : dueTime, period);
        }
    }
}
