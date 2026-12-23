using RecipeVault.Application.Recipes;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Notices a store that stops answering after it had answered, so the outage shows at
/// <c>/api/health</c>. It asks on its own timer (<see cref="StoreCheckSchedule.RecheckInterval"/>),
/// so no number of health requests causes a read, and none waits for one. One failed or slow
/// attempt changes nothing: the store counts as lost only when every quick attempt in a row fails.
/// Then it asks at the slow interval, and the first answer ends the outage. Until the store has
/// answered once, <see cref="StartupStoreCheck"/> does the asking and this waits.
/// </summary>
internal sealed class StoreOutageWatch(
    StoreProbe probe,
    StoreCheckResult result,
    StoreCheckSchedule schedule,
    ILogger<StoreOutageWatch> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (true)
        {
            await Task.Delay(schedule.RecheckInterval, stoppingToken);
            if (result.Value == StoreCheckResult.Ok && await QuickAttemptsAsync(stoppingToken) is { } error)
            {
                // Safe to log whole: the probe sends no user content the store could quote.
                result.Set(StoreCheckResult.Failed);
                logger.LogError(
                    error,
                    "The recipe store stopped answering ({Attempts} attempts failed); asking again every {IntervalSeconds} s until it does",
                    schedule.RetryDelays.Count + 1,
                    schedule.SlowRetryInterval.TotalSeconds);

                await UntilAnsweredAsync(stoppingToken);
                result.Set(StoreCheckResult.Ok);
                logger.LogInformation("The recipe store answers again");
            }
        }
    }

    /// <summary>Null as soon as one attempt gets an answer, otherwise why the last one did not.</summary>
    private async Task<Exception?> QuickAttemptsAsync(CancellationToken stoppingToken)
    {
        for (var attempt = 0; ; attempt++)
        {
            var error = await StoreAttempt.TryAsync(probe, schedule.AttemptTimeout, stoppingToken);
            if (error is null || attempt == schedule.RetryDelays.Count)
            {
                return error;
            }

            // Types only, as in StartupStoreCheck.
            logger.LogInformation(
                "Store check: attempt {Attempt} failed ({ErrorType}, cause {Cause}); trying again",
                attempt + 1,
                error.GetType().Name,
                error.InnerException?.GetType().Name);
            await Task.Delay(schedule.RetryDelays[attempt], stoppingToken);
        }
    }

    private async Task UntilAnsweredAsync(CancellationToken stoppingToken)
    {
        do
        {
            await Task.Delay(schedule.SlowRetryInterval, stoppingToken);
        }
        while (await StoreAttempt.TryAsync(probe, schedule.AttemptTimeout, stoppingToken) is not null);
    }
}
