using System.Globalization;
using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>The counts behind the daily byte budgets: exact under load, bounded in memory, one day at a time.</summary>
public sealed class DailyByteCountTests
{
    private static readonly DailyByteCaller Lists = new(DailyByteKind.Lists, "user-1", MayBeCut: true);

    [Fact]
    public async Task Bytes_counted_at_the_same_moment_are_all_counted_and_never_pass_the_cut()
    {
        using var api = DailyByteApi.Create();
        var budget = api.Services.GetRequiredService<DailyByteBudget>();
        var sent = 0L;

        // 64 MB offered by 16 answers at once, against a cut at 30 MB.
        await Task.WhenAll(Enumerable.Range(0, 16).Select(_ => Task.Run(() =>
        {
            for (var i = 0; i < 4_000; i++)
            {
                if (budget.TryCount(Lists, 1_000))
                {
                    Interlocked.Add(ref sent, 1_000);
                }
            }
        })));

        Assert.Equal(30_000_000, sent);
        Assert.Equal(30_000_000, budget.UsedByApp);
    }

    [Fact]
    public void An_answer_that_runs_over_midnight_counts_for_the_new_day_from_then_on()
    {
        var clock = new MovableClock(DailyByteApi.LateEvening);
        using var api = DailyByteApi.Create(clock: clock);
        var budget = api.Services.GetRequiredService<DailyByteBudget>();
        Assert.True(budget.TryCount(Lists, 29_000_000));

        clock.Advance(TimeSpan.FromHours(2));

        Assert.True(budget.TryCount(Lists, 2_000_000));
        Assert.Equal(2_000_000, budget.UsedByApp);
        Assert.Equal((22 * 3600) + 3601, budget.SecondsUntilReset());
    }

    /// <summary>
    /// Midnight falls after the clock's 1st reading during the request, then after its 2nd, and so
    /// on. Whichever it is, a refusal points at that midnight and not at the one a day later.
    /// </summary>
    [Fact]
    public async Task A_refusal_just_before_midnight_never_says_to_wait_for_the_next_day()
    {
        var refusals = 0;
        for (var readings = 1; readings <= 10; readings++)
        {
            var clock = new ClockPassingMidnight();
            using var api = TestApi.LocalDevWith(services =>
            {
                services.RemoveAll<TimeProvider>();
                services.AddSingleton<TimeProvider>(clock);
                services.Configure<DailyByteOptions>(o => o.Enabled = true);
            });
            var budget = api.Services.GetRequiredService<DailyByteBudget>();
            budget.TryCount(new DailyByteCaller(DailyByteKind.Lists, DailyByteApi.Me, MayBeCut: false), 60_000_000);

            clock.PassMidnightAfter(readings);
            using var response = await api.Client.GetAsync("/api/recipes");

            if (response.StatusCode == HttpStatusCode.TooManyRequests)
            {
                refusals++;
                Assert.Equal("1", Assert.Single(response.Headers.GetValues("Retry-After")));
            }
        }

        Assert.NotEqual(0, refusals);
    }

    [Fact]
    public void A_full_table_keeps_the_callers_it_has_and_counts_new_ones_together()
    {
        var table = new DailyByteTable(capacity: 2);
        table.Add("a", 10);
        table.Add("b", 20);
        table.Add("c", 5);
        table.Add("d", 6);
        table.Add("a", 1);

        Assert.Equal(2, table.Count);
        Assert.Equal((11, 20), (table.Used("a"), table.Used("b")));
        Assert.Equal((11, 11, 11), (table.Used("c"), table.Used("d"), table.Used("never seen")));

        table.Clear();
        Assert.Equal((0, 0), (table.Count, table.Used("c")));
    }

    [Fact]
    public void The_shipped_table_stays_at_ten_thousand_callers()
    {
        var table = new DailyByteTable();
        for (var i = 0; i < 12_000; i++)
        {
            table.Add(i.ToString(CultureInfo.InvariantCulture), 1);
        }

        Assert.Equal(10_000, table.Count);
    }

    /// <summary>Half a second before midnight UTC, then exactly midnight after the set number of readings.</summary>
    private sealed class ClockPassingMidnight : TimeProvider
    {
        private static readonly DateTimeOffset Midnight = new(2026, 12, 23, 0, 0, 0, TimeSpan.Zero);
        private int _readingsLeft = int.MaxValue;

        public void PassMidnightAfter(int readings) => Volatile.Write(ref _readingsLeft, readings);

        public override DateTimeOffset GetUtcNow() =>
            Interlocked.Decrement(ref _readingsLeft) >= 0 ? Midnight.AddMilliseconds(-500) : Midnight;
    }
}
