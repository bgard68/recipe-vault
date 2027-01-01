using System.Threading.Channels;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Ends the wait between two attempts as soon as something else hears from the database: an outage that is over
/// would otherwise still show at <c>/api/health</c> until the next attempt, half an hour at worst. What is heard
/// can also be an error, so it only brings the next attempt forward, and that decides. It wakes nothing: who is
/// heard has just been answered by a database that is awake.
/// </summary>
internal sealed class StoreAnswerSignal(TimeProvider clock)
{
    /// <summary>The least between two attempts, for a database that answers every request with an error.</summary>
    public static readonly TimeSpan BetweenAttempts = TimeSpan.FromSeconds(10);

    private static readonly AsyncLocal<bool> IsAttempt = new();

    private readonly Channel<bool> _heard = Channel.CreateBounded<bool>(
        new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropWrite });

    private volatile bool _isAwaited;

    /// <summary>
    /// What the calling method reads from here on is an attempt of its own, and not something that it heard:
    /// one that is answered with an error must not bring the next one forward.
    /// </summary>
    public static void AttemptsFromHere() => IsAttempt.Value = true;

    /// <summary>Something arrived from the database. Called for every read, so it does next to nothing.</summary>
    public void Heard()
    {
        if (_isAwaited && !IsAttempt.Value)
        {
            _heard.Writer.TryWrite(true);
        }
    }

    /// <summary>Waits for <paramref name="time"/>, or until something is heard. True in the second case.</summary>
    /// <exception cref="OperationCanceledException">The app is shutting down (<paramref name="stoppingToken"/>).</exception>
    public async Task<bool> WaitAsync(TimeSpan time, CancellationToken stoppingToken)
    {
        var started = clock.GetTimestamp();
        _heard.Reader.TryRead(out _);
        _isAwaited = true;
        try
        {
            using var over = new CancellationTokenSource(time, clock);
            using var either = CancellationTokenSource.CreateLinkedTokenSource(over.Token, stoppingToken);
            await _heard.Reader.ReadAsync(either.Token);
        }
        catch (OperationCanceledException) when (!stoppingToken.IsCancellationRequested)
        {
            // Not an error: the time is over and nothing was heard.
            return false;
        }
        finally
        {
            _isAwaited = false;
        }

        var least = time < BetweenAttempts ? time : BetweenAttempts;
        if (least - clock.GetElapsedTime(started) is { Ticks: > 0 } rest)
        {
            await Task.Delay(rest, clock, stoppingToken);
        }

        return true;
    }
}
