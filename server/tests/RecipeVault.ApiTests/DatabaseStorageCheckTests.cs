using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Testing;
using Microsoft.Extensions.Options;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>The warning about the storage: at most once a day, and only right after the database was used.</summary>
public sealed class DatabaseStorageCheckTests
{
    private static readonly DateTimeOffset Start = new(2027, 1, 1, 8, 0, 0, TimeSpan.Zero);
    private readonly MovableClock _clock = new(Start);
    private readonly FakeLogger<DatabaseStorageCheck> _log = new();
    private int _asked;
    private Func<CancellationToken, Task<long>> _size = _ => Task.FromResult(599_999_999L);

    private DatabaseStorageCheck Check() => new(
        cancellationToken =>
        {
            Interlocked.Increment(ref _asked);
            return _size(cancellationToken);
        },
        _clock,
        Options.Create(new DatabaseUsageOptions()),
        _log);

    private async Task UseAtAsync(DatabaseStorageCheck check, TimeSpan sinceStart)
    {
        _clock.Advance(Start + sinceStart - _clock.GetUtcNow());
        check.AfterUse();
        await check.Running;
    }

    [Fact]
    public async Task It_asks_ten_minutes_after_the_start_at_the_earliest_and_then_once_a_day()
    {
        await using var check = Check();
        await UseAtAsync(check, TimeSpan.Zero);
        await UseAtAsync(check, TimeSpan.FromMinutes(10) - TimeSpan.FromSeconds(1));
        Assert.Equal(0, _asked);

        for (var minutes = 10; minutes < 10 + (24 * 60); minutes += 7)
        {
            await UseAtAsync(check, TimeSpan.FromMinutes(minutes));
        }

        Assert.Equal(1, _asked);
        await UseAtAsync(check, TimeSpan.FromMinutes(10 + (24 * 60)));
        Assert.Equal(2, _asked);
        Assert.Equal(0, _log.Collector.Count);
    }

    [Fact]
    public async Task It_never_asks_by_itself()
    {
        await using var check = Check();
        _clock.Advance(TimeSpan.FromDays(30));
        await Task.Delay(100);

        Assert.Equal(0, _asked);
    }

    [Theory]
    [InlineData(600_000_000, "The database holds 600 MB, 60% of the 1000 MB it may: when it is full, nothing can be saved")]
    [InlineData(1_200_000_000, "The database holds 1200 MB, 120% of the 1000 MB it may: when it is full, nothing can be saved")]
    public async Task From_sixty_percent_on_it_warns(long bytes, string message)
    {
        _size = _ => Task.FromResult(bytes);
        await using var check = Check();

        await UseAtAsync(check, TimeSpan.FromHours(1));

        Assert.Equal((LogLevel.Warning, message), (_log.LatestRecord.Level, _log.LatestRecord.Message));
    }

    [Fact]
    public async Task Many_uses_at_once_ask_once()
    {
        await using var check = Check();
        _clock.Advance(TimeSpan.FromHours(1));

        Parallel.For(0, 500, _ => check.AfterUse());
        await check.Running;

        Assert.Equal(1, _asked);
    }

    [Fact]
    public async Task One_that_fails_says_only_how_and_is_tried_again_in_an_hour()
    {
        _size = _ => throw new InvalidOperationException("SECRET-HOST");
        await using var check = Check();

        await UseAtAsync(check, TimeSpan.FromHours(1));
        await UseAtAsync(check, TimeSpan.FromHours(2) - TimeSpan.FromSeconds(1));
        Assert.Equal(1, _asked);
        Assert.DoesNotContain("SECRET", $"{_log.LatestRecord.Message} {_log.LatestRecord.Exception}", StringComparison.Ordinal);

        await UseAtAsync(check, TimeSpan.FromHours(2));
        Assert.Equal(2, _asked);
    }

    [Fact]
    public async Task The_end_of_the_app_ends_one_under_way_without_a_word()
    {
        _size = async cancellationToken =>
        {
            await Task.Delay(Timeout.Infinite, cancellationToken);
            return 0;
        };
        var check = Check();
        _clock.Advance(TimeSpan.FromHours(1));
        check.AfterUse();

        await check.DisposeAsync();

        Assert.True(check.Running.IsCompletedSuccessfully);
        Assert.Equal(0, _log.Collector.Count);
    }

    /// <summary>The place it is called from may have held the context back already.</summary>
    [Fact]
    public async Task It_can_be_called_where_the_context_is_held_back()
    {
        await using var check = Check();
        _clock.Advance(TimeSpan.FromHours(1));
        using (ExecutionContext.SuppressFlow())
        {
            check.AfterUse();
        }

        await check.Running;
        Assert.Equal(1, _asked);
    }
}
