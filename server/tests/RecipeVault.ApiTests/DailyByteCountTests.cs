using System.Globalization;
using Microsoft.Extensions.DependencyInjection;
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
}
