using RecipeVault.Application.Recipes;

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
}

/// <summary>
/// Asks the store for one answer in the background when the process starts (<see cref="StoreProbe"/>),
/// so a deployment that cannot reach its database is visible at <c>/api/health</c> before a user
/// finds out. It never delays or fails start-up: the API keeps running whatever this finds. It
/// stops at the first answer; from then on <see cref="StoreOutageWatch"/> looks for a later outage.
/// </summary>
internal sealed class StartupStoreCheck(
    StoreProbe probe,
    StoreCheckResult result,
    StoreCheckSchedule schedule,
    ILogger<StartupStoreCheck> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var quickAttempts = schedule.RetryDelays.Count + 1;
        for (var attempt = 1; ; attempt++)
        {
            if (await StoreAttempt.TryAsync(probe, schedule.AttemptTimeout, stoppingToken) is not { } error)
            {
                result.Set(StoreCheckResult.Ok);
                logger.LogInformation("Start-up store check: the recipe store answered (attempt {Attempt})", attempt);
                return;
            }

            if (attempt == quickAttempts)
            {
                // Safe to log whole: the probe sends no user content the store could quote.
                result.Set(StoreCheckResult.Failed);
                logger.LogError(
                    error,
                    "Start-up store check failed: the recipe store did not answer in {Attempts} attempts; asking again every {IntervalSeconds} s until it does",
                    quickAttempts,
                    schedule.SlowRetryInterval.TotalSeconds);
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

            await Task.Delay(
                attempt < quickAttempts ? schedule.RetryDelays[attempt - 1] : schedule.SlowRetryInterval,
                stoppingToken);
        }
    }
}

internal static class StoreCheckSetup
{
    public static IServiceCollection AddRecipeVaultStoreCheck(this IServiceCollection services) =>
        services
            .AddSingleton<StoreProbe>()
            .AddSingleton<StoreCheckResult>()
            .AddSingleton(StoreCheckSchedule.Default)
            .AddHostedService<StartupStoreCheck>()
            .AddHostedService<StoreOutageWatch>();
}
