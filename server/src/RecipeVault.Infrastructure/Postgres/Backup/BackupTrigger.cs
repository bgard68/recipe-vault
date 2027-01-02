using Microsoft.Extensions.Logging;
using RecipeVault.Application.Freshness;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Starts <see cref="BackupRun"/> after a call to the database, at most once at a time and once a day. Not on
/// a timer, which would wake a sleeping database; <see cref="BackupRenewal"/> is the one other caller. It runs beside the request that set it off, which neither
/// waits for it nor learns how it went; <see cref="BackupStatus"/> and the log do.
/// </summary>
internal sealed class BackupTrigger(BackupRun run, BackupStatus status, TimeProvider clock, ILogger<BackupTrigger> logger)
    : IAsyncDisposable, IDisposable
{
    /// <summary>For all of one run. One that hangs must not hold its database connection for ever.</summary>
    public static readonly TimeSpan MaxTime = TimeSpan.FromMinutes(10);

    private static readonly TimeSpan AfterFailure = TimeSpan.FromHours(1);

    /// <summary>No run asks for more. If it is further off, the clock was set back, and the time is worth nothing.</summary>
    private static readonly TimeSpan LongestWait = TimeSpan.FromDays(1);

    private readonly CancellationTokenSource _stop = new();
    private long _dueTicks;
    private volatile Task _running = Task.CompletedTask;

    /// <summary>The run under way, or the last one. Never fails.</summary>
    public Task Running => _running;

    /// <summary>Costs nothing when none is due. Never fails and never waits.</summary>
    public void AfterUse()
    {
        var now = clock.GetUtcNow();
        var due = Interlocked.Read(ref _dueTicks);

        // For as long as a run may take, and longer, the one that gets past this is the only one.
        if ((now.UtcTicks < due && due - now.UtcTicks <= LongestWait.Ticks) || _stop.IsCancellationRequested
            || Interlocked.CompareExchange(ref _dueTicks, (now + AfterFailure).UtcTicks, due) != due)
        {
            return;
        }

        _running = Detached.Run(RunAsync);
    }

    /// <summary>Stops a run that is under way, and waits for it to clean up after itself.</summary>
    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        await _running;
    }

    /// <summary>Stops a run that is under way, without waiting. What it leaves, the next one clears away.</summary>
    public void Dispose() => _stop.Cancel();

    private async Task RunAsync()
    {
        try
        {
            using var limit = new CancellationTokenSource(MaxTime, clock);
            using var either = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token, limit.Token);
            var next = await run.RunAsync(either.Token, _stop.Token);
            Interlocked.Exchange(ref _dueTicks, next.UtcTicks);
        }
        catch (Exception) when (_stop.IsCancellationRequested)
        {
            // The app is shutting down and took the run with it; whatever it failed with is the result of that.
            logger.LogInformation("The backup was stopped because the app is stopping; it is tried again later");
        }
        catch (Exception error)
        {
            // Everything, because nobody waits for this and an error that got out would be lost. It is tried
            // again in an hour at the soonest (BackupAttempts). The type and code only: an error's text can
            // hold a path, or quote a document. Logged first: whoever sees the state then finds the reason.
            logger.LogError("The backup failed ({Cause}, {Code})", error.GetType().Name, ErrorCode.Of(error));
            status.SetFailed();
        }
    }
}
