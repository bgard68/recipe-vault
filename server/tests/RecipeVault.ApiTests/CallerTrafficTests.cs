using System.Globalization;
using Microsoft.Extensions.Logging.Testing;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>How much one caller may read from the database in a day, without the rest of the app.</summary>
public sealed class CallerTrafficTests
{
    private const long Megabyte = DatabaseUsageOptions.BytesPerMegabyte;
    private static readonly DatabaseCaller Alice = new("alice-id", ByAddress: false);
    private static readonly DatabaseCaller Bob = new("bob-id", ByAddress: false);
    private static readonly DatabaseCaller Address = new("203.0.113.7", ByAddress: true);

    private readonly MovableClock _clock = new(DailyByteApi.LateEvening);
    private readonly FakeLogger<CallerTraffic> _log = new();
    private readonly CallerTraffic _traffic;
    private readonly CallerTurns _turns;
    private readonly DatabaseTraffic _everybody;

    public CallerTrafficTests()
    {
        var options = Options.Create(new DatabaseUsageOptions());
        _traffic = new CallerTraffic(_clock, options, _log);
        _everybody = new DatabaseTraffic(_clock, options, NullLogger<DatabaseTraffic>.Instance);
        _turns = new CallerTurns(_traffic, _everybody, options, TimeProvider.System);
    }


    [Fact]
    public void The_one_who_read_too_much_is_refused_and_nobody_else()
    {
        _traffic.Add(Alice, (30 * Megabyte) - 1);
        Assert.Null(_traffic.SecondsUntilAllowed(Alice));

        _traffic.Add(Alice, 1);

        Assert.Equal(3601, _traffic.SecondsUntilAllowed(Alice));
        Assert.Null(_traffic.SecondsUntilAllowed(Bob));
        Assert.Null(_traffic.SecondsUntilAllowed(Address));
        Assert.Null(_traffic.SecondsUntilAllowed(Alice with { ByAddress = true }));
    }

    [Fact]
    public void Saves_end_later_than_reads()
    {
        _traffic.Add(Alice, (55 * Megabyte) - 1);
        Assert.NotNull(_traffic.SecondsUntilAllowed(Alice));
        Assert.Null(_traffic.SecondsUntilAllowed(Alice, saves: true));

        _traffic.Add(Alice, 1);

        Assert.Equal(3601, _traffic.SecondsUntilAllowed(Alice, saves: true));
        Assert.Null(_traffic.SecondsUntilAllowed(Bob, saves: true));
    }

    [Fact]
    public void Midnight_ends_it_and_the_wait_is_until_then()
    {
        _traffic.Add(Alice, 30 * Megabyte);
        _clock.Advance(TimeSpan.FromSeconds(3600));
        Assert.Equal(1, _traffic.SecondsUntilAllowed(Alice));

        _clock.Advance(TimeSpan.FromSeconds(1));

        Assert.Null(_traffic.SecondsUntilAllowed(Alice));
    }

    [Fact]
    public void Ever_new_addresses_neither_fill_the_memory_nor_refuse_a_user()
    {
        for (var i = 0; i < DailyByteTable.DefaultCapacity + 5_000; i++)
        {
            _traffic.Add(new DatabaseCaller(i.ToString(CultureInfo.InvariantCulture), ByAddress: true), Megabyte);
        }

        // Those for whom there was no room share one count; an address that was there before keeps its own.
        Assert.NotNull(_traffic.SecondsUntilAllowed(new DatabaseCaller("one more", ByAddress: true)));
        Assert.Null(_traffic.SecondsUntilAllowed(new DatabaseCaller("0", ByAddress: true)));
        Assert.Null(_traffic.SecondsUntilAllowed(Alice));
    }

    [Fact]
    public async Task It_is_logged_once_and_does_not_say_who()
    {
        await Task.WhenAll(Enumerable.Range(0, 100).Select(_ => Task.Run(() => _traffic.Add(Alice, Megabyte))));
        _traffic.Add(Address, 60 * Megabyte);

        Assert.Equal(
            [
                "One address read 30 MB from the database today: its reads are refused until midnight UTC",
                "One user read 30 MB from the database today: its reads are refused until midnight UTC",
                "One user read 55 MB from the database today: its saves are refused until midnight UTC",
            ],
            _log.Collector.GetSnapshot().Select(r => r.Message).Order(StringComparer.Ordinal));
    }

    /// <summary>
    /// The largest requests of every kind, all at once and just before each limit: never the 80 MB where photos end
    /// for everybody. The changes of one recipe get in each other's way, as in the store, and then read it again.
    /// </summary>
    [Theory]
    [InlineData(0)]
    [InlineData(30)]
    [InlineData(55)]
    public async Task One_user_who_sends_everything_at_once_stays_below_what_is_refused_to_everybody(int megabytesBefore)
    {
        _traffic.Add(Alice, Math.Max((megabytesBefore * Megabyte) - 1, 0));
        var version = 0;
        (DatabaseCost Cost, bool Saves)[] kinds =
        [
            (new(DatabaseCost.WholeAccount), false), (new(DatabaseCost.OneRecipe), false), (new(Megabyte / 10), false),
            (new(DatabaseCost.WholeAccount), true), (new(DatabaseCost.OneRecipe), true), (new(2 * DatabaseCost.OneRecipe, "r-1"), true),
        ];

        await Task.WhenAll(kinds.SelectMany(kind => Enumerable.Range(0, 40).Select(_ => Task.Run(async () =>
        {
            using var turn = await _turns.TakeAsync(Alice, kind.Cost, kind.Saves, CancellationToken.None);
            for (var attempt = 0; turn is not null && attempt < 3 && _traffic.SecondsUntilAllowed(Alice, kind.Saves) is null; attempt++)
            {
                var seen = Volatile.Read(ref version);
                await Task.Delay(20);
                _traffic.Add(Alice, kind.Cost.Bytes);
                if (kind.Cost.Edits is null || Interlocked.CompareExchange(ref version, seen + 1, seen) == seen)
                {
                    return;
                }
            }
        }))));

        Assert.InRange(_traffic.Used(Alice), 55 * Megabyte, (80 * Megabyte) - 1);
    }

    /// <summary>The attack of the review, with more addresses: each is let in by its own limit, and nothing else holds them together.</summary>
    [Fact]
    public async Task Many_addresses_at_once_stay_below_the_part_for_shared_links()
    {
        await Task.WhenAll(Enumerable.Range(0, 200).Select(i => Task.Run(async () =>
        {
            var address = new DatabaseCaller($"203.0.113.{i % 20}", ByAddress: true);
            using var turn = await _turns.TakeAsync(address, new DatabaseCost(DatabaseCost.OneRecipe), saves: false, CancellationToken.None);
            if (turn is not null && _everybody.SecondsUntilAllowed(DailyByteKind.Shared) is null)
            {
                await Task.Delay(20);
                _everybody.Add(DatabaseCost.OneRecipe, forSharedLink: true);
            }
        })));

        Assert.InRange(_everybody.ReadForSharedLinks, 38 * Megabyte, 42 * Megabyte);
    }

    [Fact]
    public async Task Everybody_gets_a_turn_and_only_so_many_of_one_caller_at_once()
    {
        foreach (var (cost, saves, places) in new[]
        {
            (new DatabaseCost(DatabaseCost.WholeAccount), false, 2), (new DatabaseCost(DatabaseCost.OneRecipe), false, 28),
            (new DatabaseCost(DatabaseCost.OneRecipe), true, 42), (new DatabaseCost(2 * DatabaseCost.OneRecipe, "r-1"), true, 8),
        })
        {
            var gate = new Lock();
            var (running, most) = (0, 0);
            await Task.WhenAll(Enumerable.Range(0, 100).Select(_ => Task.Run(async () =>
            {
                using var turn = await _turns.TakeAsync(Alice, cost, saves, CancellationToken.None);
                Assert.NotNull(turn);
                lock (gate)
                {
                    most = Math.Max(most, ++running);
                }

                await Task.Delay(50);
                lock (gate)
                {
                    running--;
                }
            })));

            Assert.Equal(places, most);
        }
    }

    [Fact]
    public async Task Nobody_waits_for_another_caller_and_who_waits_goes_on_when_there_is_room()
    {
        var whole = new DatabaseCost(DatabaseCost.WholeAccount);
        var first = await _turns.TakeAsync(Alice, whole, saves: false, CancellationToken.None);
        await _turns.TakeAsync(Alice, whole, saves: false, CancellationToken.None);
        var next = _turns.TakeAsync(Alice, whole, saves: false, CancellationToken.None);

        Assert.False(next.IsCompleted);
        Assert.True(_turns.TakeAsync(Bob, whole, saves: false, CancellationToken.None).IsCompletedSuccessfully);
        var save = _turns.TakeAsync(Alice, whole, saves: true, CancellationToken.None);
        Assert.True(save.IsCompletedSuccessfully);
        (await save)!.Dispose();
        Assert.False(next.IsCompleted);

        first!.Dispose();
        Assert.NotNull(await next.WaitAsync(TimeSpan.FromSeconds(10)));
    }

    /// <summary>Who leaves or gives up must not take a turn with them, or the caller would be shut out for good.</summary>
    [Fact]
    public async Task Who_leaves_or_waits_too_long_takes_no_turn_away()
    {
        var turns = new CallerTurns(_traffic, _everybody, Options.Create(new DatabaseUsageOptions()), new HastyClock());
        for (var round = 0; round < 2; round++)
        {
            var held = new List<IDisposable?>();
            for (var i = 0; i < 2; i++)
            {
                held.Add(await TakeAsync(CancellationToken.None));
            }

            Assert.DoesNotContain(null, held);
            Assert.Null(await TakeAsync(CancellationToken.None));
            using var leaves = new CancellationTokenSource();
            await leaves.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => TakeAsync(leaves.Token));

            foreach (var turn in held)
            {
                turn!.Dispose();
                turn.Dispose();
            }
        }

        Task<IDisposable?> TakeAsync(CancellationToken cancellationToken) =>
            turns.TakeAsync(Alice, new DatabaseCost(DatabaseCost.WholeAccount), saves: false, cancellationToken);
    }

    /// <summary>Every wait is over after a tenth of a second.</summary>
    private sealed class HastyClock : TimeProvider
    {
        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            Assert.Equal(CallerTurns.LongestWait, dueTime);
            return base.CreateTimer(callback, state, TimeSpan.FromMilliseconds(100), period);
        }
    }
}
