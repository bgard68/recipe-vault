using RecipeVault.Application.Recipes;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// What <see cref="StoreOutageWatch"/> is for, without a timer: for PostgreSQL, where asking a healthy
/// database every few minutes would keep it awake for nothing. A request that failed because of the database
/// (<see cref="StoreFailureSignal"/>) starts the quick attempts, and only when all of them fail does the
/// outage show. Then it asks more and more rarely, until the first answer.
/// <para>
/// So an outage shows once somebody was affected by it. Its end shows within seconds of the first call that the
/// database answers, whoever made it (<see cref="StoreAnswerSignal"/>), and with nobody using the app at the
/// latest one slow interval after it.
/// </para>
/// </summary>
internal sealed class StoreFailureWatch(
    StoreProbe probe,
    StoreCheckResult result,
    StoreCheckSchedule schedule,
    StoreFailureSignal failures,
    StoreAnswerSignal answers,
    TimeProvider clock,
    ILogger<StoreFailureWatch> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        StoreAnswerSignal.AttemptsFromHere();
        while (true)
        {
            await failures.WaitAsync(stoppingToken);

            // Not before the start-up check is done: until then that one does the asking.
            if (result.Value != StoreCheckResult.Ok)
            {
                continue;
            }

            if (await StoreAttempt.SeveralAsync(probe, schedule, clock, logger, stoppingToken) is { } error)
            {
                result.Set(StoreCheckResult.Failed);

                // Types and codes only: what the driver says can name the server and the role.
                logger.LogError(
                    "The recipe store stopped answering ({Attempts} attempts failed, the last with {Error}); asking again every {IntervalSeconds} s until it does",
                    schedule.RetryDelays.Count + 1,
                    DatabaseError.Describe(error),
                    schedule.SlowRetrySeconds);

                await UntilAnsweredAsync(stoppingToken);
                result.Set(StoreCheckResult.Ok);
                logger.LogInformation("The recipe store answers again");
            }

            // Requests that go on failing although the database answers must not make this ask all the time.
            await Task.Delay(schedule.SlowRetryInterval, clock, stoppingToken);
        }
    }

    private async Task UntilAnsweredAsync(CancellationToken stoppingToken)
    {
        var attempt = 0;
        do
        {
            if (!await answers.WaitAsync(schedule.SlowRetryDelay(attempt), stoppingToken))
            {
                attempt++;
            }
        }
        while (await StoreAttempt.TryAsync(probe, schedule.AttemptTimeout, stoppingToken) is not null);
    }
}
