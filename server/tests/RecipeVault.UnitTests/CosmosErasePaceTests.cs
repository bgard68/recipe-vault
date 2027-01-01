using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>All erases of whole lists keep one pace together, on a clock that the test moves.</summary>
public sealed class CosmosErasePaceTests
{
    private const double PerSecond = 200;
    private static readonly CancellationToken None = CancellationToken.None;
    private static readonly TimeSpan Soon = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan Instant = TimeSpan.FromMilliseconds(1);

    private readonly FakeTimeProvider _clock = new();
    private readonly CosmosErasePace _pace;

    public CosmosErasePaceTests() => _pace = new CosmosErasePace(_clock);

    private Task EraseAsync(int deletes, double charge, Action? onDelete = null) =>
        _pace.RunAsync(
            async () =>
            {
                for (var i = 0; i < deletes; i++)
                {
                    await _pace.DeleteAsync(
                        PerSecond,
                        () =>
                        {
                            onDelete?.Invoke();
                            return Task.FromResult(charge);
                        },
                        None);
                }
            },
            None);

    /// <summary>An erase that has the turn until the returned source is completed.</summary>
    private (Task Erase, TaskCompletionSource End) Hold()
    {
        var end = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        return (_pace.RunAsync(() => end.Task, None), end);
    }

    [Fact]
    public async Task A_delete_waits_until_the_cost_of_the_one_before_is_spread_out_and_nothing_waits_after_the_last()
    {
        var deletes = 0;
        var erase = EraseAsync(2, charge: 100, () => deletes++);
        Assert.Equal(1, deletes);

        _clock.Advance(TimeSpan.FromSeconds(0.5) - Instant);
        Assert.Equal(1, deletes);

        _clock.Advance(Instant);
        await erase.WaitAsync(Soon);
        Assert.Equal(2, deletes);
    }

    /// <summary>Ten requests at once, of one user or of ten: 5 deletes of 50 RU each, 2,500 RU in all.</summary>
    [Fact]
    public async Task Erases_at_the_same_moment_stay_under_the_limit_together()
    {
        const double charge = 50;
        var total = 0.0;
        var most = 0.0;
        var start = _clock.GetTimestamp();

        // Only one runs at a time, so nothing here is changed by two at once.
        var all = Task.WhenAll(Enumerable.Range(0, 10).Select(_ => EraseAsync(5, charge, () =>
        {
            // What was spent before this delete must fit into the time that has passed.
            most = Math.Max(most, total - (PerSecond * _clock.GetElapsedTime(start).TotalSeconds));
            total += charge;
        })));
        for (var i = 0; i < 5_000 && !all.IsCompleted; i++)
        {
            _clock.Advance(TimeSpan.FromMilliseconds(25));
            await Task.Delay(1);
        }

        await all.WaitAsync(Soon);
        Assert.Equal(2_500, total);
        Assert.InRange(most, 0, 0.001);
    }

    [Fact]
    public async Task A_second_user_starts_when_the_first_has_ended_and_owes_what_the_first_spent_last()
    {
        var (first, end) = Hold();
        var deletes = 0;
        var second = EraseAsync(1, charge: 1, () => deletes++);
        Assert.Equal(0, deletes);

        end.SetResult();
        await first.WaitAsync(Soon);
        await second.WaitAsync(Soon);
        Assert.Equal(1, deletes);

        _clock.Advance(TimeSpan.FromSeconds(1));
        await EraseAsync(1, charge: 200).WaitAsync(Soon);
        var third = EraseAsync(1, charge: 1, () => deletes++);
        Assert.False(third.IsCompleted);
        _clock.Advance(TimeSpan.FromSeconds(1));
        await third.WaitAsync(Soon);
        Assert.Equal(2, deletes);
    }

    [Fact]
    public async Task Whoever_leaves_while_waiting_is_gone_at_once_and_does_not_keep_the_turn()
    {
        var (first, end) = Hold();
        using var client = new CancellationTokenSource();
        var ran = false;
        var left = _pace.RunAsync(() => { ran = true; return Task.CompletedTask; }, client.Token);

        await client.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => left.WaitAsync(Soon));
        Assert.False(ran);
        end.SetResult();
        await first.WaitAsync(Soon);
        await EraseAsync(1, charge: 1).WaitAsync(Soon);
    }

    [Fact]
    public async Task Whoever_leaves_during_a_pause_lets_the_next_one_in()
    {
        using var client = new CancellationTokenSource();
        var left = _pace.RunAsync(
            async () =>
            {
                await _pace.DeleteAsync(PerSecond, () => Task.FromResult(200.0), client.Token);
                await _pace.DeleteAsync(PerSecond, () => Task.FromResult(200.0), client.Token);
            },
            client.Token);
        Assert.False(left.IsCompleted);

        await client.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => left.WaitAsync(Soon));
        var next = EraseAsync(1, charge: 1);
        _clock.Advance(TimeSpan.FromSeconds(1));
        await next.WaitAsync(Soon);
    }

    [Fact]
    public async Task A_failure_lets_the_next_one_in()
    {
        await Assert.ThrowsAsync<InvalidOperationException>(
            () => _pace.RunAsync(() => throw new InvalidOperationException("at once"), None));
        await Assert.ThrowsAsync<InvalidOperationException>(
            () => _pace.RunAsync(
                () => _pace.DeleteAsync(PerSecond, () => Task.FromException<double>(new InvalidOperationException("a delete")), None),
                None));

        await EraseAsync(1, charge: 1).WaitAsync(Soon);
    }

    [Fact]
    public async Task Whoever_waits_too_long_is_told_to_come_back()
    {
        var (first, end) = Hold();
        var second = EraseAsync(1, charge: 1);

        _clock.Advance(CosmosErasePace.MaxWait - Instant);
        Assert.False(second.IsCompleted);
        _clock.Advance(Instant);

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => second.WaitAsync(Soon));
        Assert.Equal((RecipeStoreFailureKind.Throttled, CosmosErasePace.RetryAfter), (error.Kind, error.RetryAfter));
        end.SetResult();
        await first.WaitAsync(Soon);
        await EraseAsync(1, charge: 1).WaitAsync(Soon);
    }

    /// <summary>A minute for a full list after the wait; the web app gives up after 90 seconds and honours at most 10.</summary>
    [Fact]
    public void The_waits_fit_the_web_app()
    {
        Assert.InRange(CosmosErasePace.MaxWait, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(20));
        Assert.InRange(CosmosErasePace.RetryAfter, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(10));
    }

    /// <summary>The store holds the pace, so one for each request would be no pace at all.</summary>
    [Fact]
    public void The_store_that_holds_the_pace_is_a_singleton()
    {
        var services = new ServiceCollection();
        services.AddInfrastructure("unused.json");

        Assert.Equal(ServiceLifetime.Singleton, Assert.Single(services, s => s.ServiceType == typeof(IDeletedRecipeStore)).Lifetime);
    }
}
