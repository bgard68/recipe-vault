using RecipeVault.Application.Recipes;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Notices a store that stops answering after it had answered, so the outage shows at
/// <c>/api/health</c>. It asks on its own timer (<see cref="StoreCheckSchedule.RecheckInterval"/>),
/// so no number of health requests causes a read, and none waits for one. One failed or slow
/// attempt changes nothing: the store counts as lost only when every quick attempt in a row fails.
/// Then it asks at the slow interval, and the first answer ends the outage. Until the store has
/// answered once, <see cref="StartupStoreCheck"/> does the asking and this waits. Not for PostgreSQL, which
/// has <see cref="StoreFailureWatch"/>.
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
            if (result.Value == StoreCheckResult.Ok
                && await StoreAttempt.SeveralAsync(probe, schedule, TimeProvider.System, logger, stoppingToken) is { } error)
            {
                // Safe to log whole: the probe sends no user content the store could quote.
                logger.LogError(
                    error,
                    "The recipe store stopped answering ({Attempts} attempts failed); asking again every {IntervalSeconds} s until it does",
                    schedule.RetryDelays.Count + 1,
                    schedule.SlowRetryInterval.TotalSeconds);
                result.Set(StoreCheckResult.Failed);

                await UntilAnsweredAsync(stoppingToken);
                logger.LogInformation("The recipe store answers again");
                result.Set(StoreCheckResult.Ok);
            }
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
