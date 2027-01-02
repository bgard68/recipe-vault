using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// What the background store checks found (<see cref="StartupStoreCheck"/>, then
/// <see cref="StoreOutageWatch"/>), for the health endpoint to report. Held in memory, so reading it
/// (as every anonymous health request does) never touches the store.
/// </summary>
internal sealed class StoreCheckResult
{
    /// <summary>Not finished yet: the first attempts are still running or being retried.</summary>
    public const string Pending = "pending";

    /// <summary>The store answered.</summary>
    public const string Ok = "ok";

    /// <summary>
    /// Every one of several attempts in a row failed, at start-up or later, and none has got an
    /// answer since. The checks keep asking slowly, so this turns into <see cref="Ok"/> once the
    /// store answers.
    /// </summary>
    public const string Failed = "failed";

    private volatile string _value = Pending;

    /// <summary>One of <see cref="Pending"/>, <see cref="Ok"/> and <see cref="Failed"/>; never any detail.</summary>
    public string Value => _value;

    /// <summary>Called after the log has it, so that whoever sees the new state also finds the reason.</summary>
    public void Set(string value) => _value = value;
}

/// <summary>
/// How hard <see cref="StartupStoreCheck"/> tries. First the quick attempts: one per entry of
/// <paramref name="RetryDelays"/>, waiting that long before the next, plus a last one. If none got
/// an answer, one more every <paramref name="SlowRetryInterval"/> until the store answers. Each
/// attempt is given up on after <paramref name="AttemptTimeout"/>.
/// </summary>
internal sealed record StoreCheckSchedule(
    TimeSpan AttemptTimeout,
    IReadOnlyList<TimeSpan> RetryDelays,
    TimeSpan SlowRetryInterval)
{
    /// <summary>
    /// Four quick attempts, over in 77 seconds at worst (all timing out) and about 17 when each
    /// fails at once, then one a minute. The deploy's health check (deploy-api.yml) asks for 5
    /// minutes, long enough for the first slow attempt to count too; a store that stays away longer
    /// fails the deploy. One count query a minute, only while the store is failing, is meant to
    /// stay a small part of F1's 60 CPU-minutes a day (its cost has not been measured).
    /// </summary>
    public static StoreCheckSchedule Default { get; } = new(
        TimeSpan.FromSeconds(15),
        [TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(10)],
        TimeSpan.FromSeconds(60));

    /// <summary>
    /// How often <see cref="StoreOutageWatch"/> asks a store that is answering: at most 288 count
    /// queries a day. With the quick attempts, an outage shows at <c>/api/health</c> within about 6
    /// and a half minutes.
    /// </summary>
    public TimeSpan RecheckInterval { get; init; } = TimeSpan.FromMinutes(5);

    /// <summary>
    /// For PostgreSQL, whose every connection keeps the database awake for minutes, and the hours it is awake
    /// are limited: as <see cref="Default"/>, but the slow attempts get rarer, down to two an hour. An outage
    /// that lasts, such as a wrong password, would otherwise use up the month's hours by asking about it.
    /// </summary>
    public static StoreCheckSchedule Postgres { get; } = Default with
    {
        LongestSlowRetryInterval = TimeSpan.FromMinutes(30),
        LogsWholeErrors = false,
    };

    /// <summary>
    /// False for PostgreSQL: the texts of its driver, and of a failed look-up of the host, name the server, which
    /// is half of what somebody needs to get in. Then only types and codes are logged.
    /// </summary>
    public bool LogsWholeErrors { get; init; } = true;

    /// <summary>When set, each slow attempt waits twice as long as the one before, up to this.</summary>
    public TimeSpan? LongestSlowRetryInterval { get; init; }

    /// <summary>What the log says about the slow attempts: the seconds between two, or from how many to how many.</summary>
    public object SlowRetrySeconds =>
        LongestSlowRetryInterval is { } longest ? $"{SlowRetryInterval.TotalSeconds:0} to {longest.TotalSeconds:0}" : SlowRetryInterval.TotalSeconds;

    /// <param name="number">Which of the slow attempts the wait is for, from 0.</param>
    public TimeSpan SlowRetryDelay(int number)
    {
        if (LongestSlowRetryInterval is not { } longest)
        {
            return SlowRetryInterval;
        }

        // As a number first: a TimeSpan cannot hold what doubling for a long outage comes to.
        var seconds = SlowRetryInterval.TotalSeconds * Math.Pow(2, number);
        return seconds < longest.TotalSeconds ? TimeSpan.FromSeconds(seconds) : longest;
    }
}

/// <summary>
/// Asks the store for one answer in the background when the process starts (<see cref="StoreProbe"/>),
/// so a deployment that cannot reach its database is visible at <c>/api/health</c> before a user
/// finds out. It never delays or fails start-up: the API keeps running whatever this finds. It
/// stops at the first answer; from then on <see cref="StoreOutageWatch"/>, or <see cref="StoreFailureWatch"/>
/// for PostgreSQL, looks for a later outage.
/// </summary>
/// <param name="probe">The question.</param>
/// <param name="result">Where the answer goes.</param>
/// <param name="schedule">When to ask.</param>
/// <param name="logger">The log.</param>
/// <param name="answers">Only used when the slow attempts get rarer, to ask sooner once the store answers others.</param>
internal sealed class StartupStoreCheck(
    StoreProbe probe,
    StoreCheckResult result,
    StoreCheckSchedule schedule,
    ILogger<StartupStoreCheck> logger,
    StoreAnswerSignal? answers = null) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        StoreAnswerSignal.AttemptsFromHere();
        var slowAttempt = 0;
        var quickAttempts = schedule.RetryDelays.Count + 1;
        for (var attempt = 1; ; attempt++)
        {
            if (await StoreAttempt.TryAsync(probe, schedule.AttemptTimeout, stoppingToken) is not { } error)
            {
                logger.LogInformation("Start-up store check: the recipe store answered (attempt {Attempt})", attempt);
                result.Set(StoreCheckResult.Ok);
                return;
            }

            if (attempt == quickAttempts)
            {
                if (schedule.LogsWholeErrors && !DatabaseError.IsIn(error))
                {
                    // No user content is in it, because the probe sends none that the store could quote.
                    logger.LogError(
                        error,
                        "Start-up store check failed: the recipe store did not answer in {Attempts} attempts; asking again every {IntervalSeconds} s until it does",
                        quickAttempts,
                        schedule.SlowRetrySeconds);
                }
                else
                {
                    logger.LogError(
                        "Start-up store check failed: the recipe store did not answer in {Attempts} attempts ({Error}); asking again every {IntervalSeconds} s until it does",
                        quickAttempts,
                        DatabaseError.Describe(error),
                        schedule.SlowRetrySeconds);
                }

                result.Set(StoreCheckResult.Failed);
            }
            else
            {
                // The slow attempts can go on for a whole outage, so they are logged below the
                // shipped log level: the error above and the answer that ends it tell the story.
                // Types only: a message can hold addresses or ids. The cause is what tells a
                // timeout from a refused connection, both of which are a RecipeStoreException.
                logger.Log(
                    attempt < quickAttempts ? LogLevel.Information : LogLevel.Debug,
                    "Start-up store check: attempt {Attempt} failed ({ErrorType}, cause {Cause}); trying again",
                    attempt,
                    error.GetType().Name,
                    error.InnerException?.GetType().Name);
            }

            if (attempt < quickAttempts)
            {
                await Task.Delay(schedule.RetryDelays[attempt - 1], stoppingToken);
            }
            else if (answers is null || schedule.LongestSlowRetryInterval is null)
            {
                await Task.Delay(schedule.SlowRetryDelay(slowAttempt++), stoppingToken);
            }
            else if (!await answers.WaitAsync(schedule.SlowRetryDelay(slowAttempt), stoppingToken))
            {
                slowAttempt++;
            }
        }
    }
}

internal static class StoreCheckSetup
{
    public static IServiceCollection AddRecipeVaultStoreCheck(this IServiceCollection services) =>
        services
            .AddSingleton<StoreProbe>()
            .AddSingleton<StoreCheckResult>()
            .AddSingleton<StoreFailureSignal>()
            .AddSingleton<StoreAnswerSignal>()
            .AddSingleton(sp => IsPostgres(sp) ? StoreCheckSchedule.Postgres : StoreCheckSchedule.Default)
            .AddHostedService<StartupStoreCheck>()
            .AddSingleton<IHostedService>(sp => IsPostgres(sp)
                ? ActivatorUtilities.CreateInstance<StoreFailureWatch>(sp)
                : ActivatorUtilities.CreateInstance<StoreOutageWatch>(sp));

    private static bool IsPostgres(IServiceProvider services) =>
        services.GetRequiredService<DatabaseChoice>().Provider == DatabaseProvider.Postgres;
}
