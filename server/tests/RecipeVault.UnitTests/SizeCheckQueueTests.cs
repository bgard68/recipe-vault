using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The queue for adding up a user's recipes: how many run at once, that one user cannot keep another
/// waiting, and that a place is free again however the check in it, or the wait for it, ended. Time
/// is moved by hand; <see cref="Soon"/> only stops a broken queue from hanging the run.
/// </summary>
public sealed class SizeCheckQueueTests
{
    private const string Busy = "busy";
    private static readonly TimeSpan Soon = TimeSpan.FromSeconds(30);
    private static readonly CancellationToken None = CancellationToken.None;

    private readonly FakeTimeProvider _clock = new();
    private readonly SizeCheckQueue _queue;
    private readonly TaskCompletionSource _open = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private int _started;

    public SizeCheckQueueTests()
    {
        _queue = new SizeCheckQueue(_clock);
    }

    /// <summary>Users who all take different turns, <see cref="Busy"/> not among them (which users share one varies by run).</summary>
    private static List<string> OtherUsers(int count)
    {
        var turns = new HashSet<int> { SizeCheckQueue.TurnOf(Busy) };
        return Enumerable.Range(0, int.MaxValue).Select(i => $"user-{i}").Where(u => turns.Add(SizeCheckQueue.TurnOf(u))).Take(count).ToList();
    }

    /// <summary>
    /// A check that runs until <see cref="_open"/>. The queue enters a free place before its first
    /// await, so by the time this returns the check has started or is in line.
    /// </summary>
    private Task<string> StuckAsync(string user, CancellationToken cancellationToken = default) =>
        _queue.RunAsync(
            user,
            async () =>
            {
                Interlocked.Increment(ref _started);
                await _open.Task;
                return user;
            },
            cancellationToken);

    private Task<string> QuickAsync(string user) => _queue.RunAsync(user, () => Task.FromResult(user), None).WaitAsync(Soon);

    private static async Task AssertGivenUpAsync(Task waiting)
    {
        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => waiting.WaitAsync(Soon));
        Assert.Equal(RecipeStoreFailureKind.Throttled, error.Kind);
        Assert.Equal(TimeSpan.FromSeconds(5), error.RetryAfter);
        Assert.IsType<TimeoutException>(error.InnerException);
    }

    [Fact]
    public async Task Another_user_gets_through_while_one_users_checks_are_stuck()
    {
        var stuck = Enumerable.Range(0, 110).Select(_ => StuckAsync(Busy)).ToList();
        Assert.Equal(1, _started);

        foreach (var other in OtherUsers(5))
        {
            Assert.Equal(other, await QuickAsync(other));
        }

        _open.SetResult();
        Assert.Equal(110, (await Task.WhenAll(stuck).WaitAsync(Soon)).Length);
    }

    [Fact]
    public async Task Only_a_few_run_at_once_and_the_rest_are_answered_after_them()
    {
        var checks = OtherUsers(10).Select(user => StuckAsync(user)).ToList();

        Assert.Equal(SizeCheckQueue.MaxAtOnce, _started);

        _open.SetResult();
        Assert.Equal(10, (await Task.WhenAll(checks).WaitAsync(Soon)).Length);
    }

    [Fact]
    public async Task A_check_that_waits_too_long_for_its_users_turn_is_given_up_on()
    {
        var stuck = StuckAsync(Busy);
        var waiting = StuckAsync(Busy);

        _clock.Advance(SizeCheckQueue.MaxWait - TimeSpan.FromMilliseconds(1));
        Assert.False(waiting.IsCompleted);
        _clock.Advance(TimeSpan.FromMilliseconds(1));
        await AssertGivenUpAsync(waiting);

        // The one that was running is not timed, and the turn is free again after it.
        _open.SetResult();
        Assert.Equal(Busy, await stuck.WaitAsync(Soon));
        Assert.Equal(1, _started);
        Assert.Equal(Busy, await QuickAsync(Busy));
    }

    [Fact]
    public async Task A_check_that_waits_too_long_for_a_place_gives_its_users_turn_back()
    {
        var running = OtherUsers(SizeCheckQueue.MaxAtOnce).Select(user => StuckAsync(user)).ToList();
        var waiting = StuckAsync(Busy);

        _clock.Advance(SizeCheckQueue.MaxWait);
        await AssertGivenUpAsync(waiting);

        _open.SetResult();
        await Task.WhenAll(running).WaitAsync(Soon);
        Assert.Equal(Busy, await QuickAsync(Busy));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_caller_who_leaves_the_line_is_cancelled_and_not_timed_out_and_holds_nothing(bool waitsForItsTurn)
    {
        var running = (waitsForItsTurn ? [Busy] : OtherUsers(SizeCheckQueue.MaxAtOnce)).Select(user => StuckAsync(user)).ToList();
        using var caller = new CancellationTokenSource();
        var waiting = StuckAsync(Busy, caller.Token);

        await caller.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiting.WaitAsync(Soon));

        _open.SetResult();
        await Task.WhenAll(running).WaitAsync(Soon);
        Assert.Equal(running.Count, _started);
        Assert.Equal(Busy, await QuickAsync(Busy));
    }

    [Fact]
    public async Task A_check_that_fails_frees_its_place_and_its_error_is_kept()
    {
        for (var i = 0; i <= SizeCheckQueue.MaxAtOnce; i++)
        {
            var error = await Assert.ThrowsAsync<InvalidOperationException>(
                () => _queue.RunAsync<bool>(Busy, () => throw new InvalidOperationException("boom"), None).WaitAsync(Soon));
            Assert.Equal("boom", error.Message);
        }

        Assert.Equal(Busy, await QuickAsync(Busy));
    }
}
