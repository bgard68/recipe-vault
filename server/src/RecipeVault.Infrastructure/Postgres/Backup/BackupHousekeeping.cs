using Microsoft.Extensions.Logging;
using RecipeVault.Application.Freshness;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Sets <see cref="BackupSweep"/> off at the first request after the app started and the first of each later
/// day (UTC), and then <see cref="BackupRenewal"/>. Any request will do, a health check included, because the
/// sweep does not touch the database, and the renewal hardly ever does. No timer: an app that nobody asks for
/// anything is stopped by App Service anyway, and sweeps when it is next started.
/// </summary>
public sealed class BackupHousekeeping : IAsyncDisposable, IDisposable
{
    private static readonly TimeSpan AfterFailure = TimeSpan.FromHours(1);

    private readonly BackupSweep? _sweep;
    private readonly BackupRenewal? _renewal;
    private readonly TimeProvider _clock;
    private readonly ILogger? _logger;
    private readonly CancellationTokenSource _stop = new();
    private long _dueTicks;
    private volatile Task _running = Task.CompletedTask;

    /// <param name="renewal">Null when backups are turned off: then the old ones go, and no new one is made.</param>
    internal BackupHousekeeping(BackupSweep? sweep, BackupRenewal? renewal, TimeProvider clock, ILogger? logger)
    {
        _sweep = sweep;
        _renewal = renewal;
        _clock = clock;
        _logger = logger;
    }

    /// <summary>The sweep under way, or the last one. Never fails.</summary>
    internal Task Running => _running;

    /// <summary>For an app that has no place for backups.</summary>
    public static BackupHousekeeping None() => new(sweep: null, renewal: null, TimeProvider.System, logger: null);

    /// <summary>Costs nothing when no sweep is due. Never fails and never waits.</summary>
    public void AfterRequest()
    {
        var now = _clock.GetUtcNow();
        var due = Interlocked.Read(ref _dueTicks);

        // Due too when the clock was set back: a day that was ahead by mistake must not put the sweep off.
        var isDue = now.UtcTicks >= due || due > BackupSchedule.NextDay(now).UtcTicks;
        if (_sweep is null || !isDue || _stop.IsCancellationRequested
            || Interlocked.CompareExchange(ref _dueTicks, BackupSchedule.NextDay(now).UtcTicks, due) != due)
        {
            return;
        }

        _running = Detached.Run(() => RunAsync(_sweep, now));
    }

    /// <summary>Stops a sweep that is under way, and waits for it. Two containers hold this one, so it may come twice.</summary>
    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        await _running;
    }

    /// <summary>Stops it without waiting. A sweep that was cut short is done by the next one.</summary>
    public void Dispose() => _stop.Cancel();

    private async Task RunAsync(BackupSweep sweep, DateTimeOffset now)
    {
        try
        {
            var newest = await sweep.RunAsync(_stop.Token);
            if (_renewal is not null)
            {
                var next = await _renewal.SetOffIfDueAsync(newest, _stop.Token);
                Interlocked.Exchange(ref _dueTicks, next.UtcTicks);
            }
        }
        catch (OperationCanceledException) when (_stop.IsCancellationRequested)
        {
            // The app is stopping. Nothing is lost: it sweeps again when it is next started.
        }
        catch (Exception error)
        {
            // Everything, because nobody waits for this and an error that got out would be lost. It is tried
            // again in an hour. The type and code only: an error's text can hold a path.
            Interlocked.Exchange(ref _dueTicks, (now + AfterFailure).UtcTicks);
            _logger?.LogError("Old backups could not be looked for ({Cause}, {Code})", error.GetType().Name, ErrorCode.Of(error));
        }
    }
}
