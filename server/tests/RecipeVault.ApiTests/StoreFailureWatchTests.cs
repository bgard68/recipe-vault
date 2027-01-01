using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Npgsql;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The outage notice for PostgreSQL: a healthy database is never asked, and one that is gone more and more
/// rarely. Over the whole API, with the stores in memory and the database only said to be PostgreSQL.
/// </summary>
public sealed class StoreFailureWatchTests
{
    private static readonly StoreCheckSchedule Fast = StoreCheckSchedule.Postgres with
    {
        RetryDelays = [TimeSpan.Zero, TimeSpan.Zero],
        SlowRetryInterval = TimeSpan.FromMilliseconds(1),
        RecheckInterval = TimeSpan.FromMilliseconds(1),
    };

    private int _reads;
    private volatile bool _down;

    private int Reads => Volatile.Read(ref _reads);

    private static RecipeStoreException Unavailable(RecipeStoreFailureKind kind = RecipeStoreFailureKind.Unavailable) =>
        new(kind, retryAfter: null, activityId: null, new PostgresException("secret-host refused", "FATAL", "FATAL", "57P01"));

    private TestApi Api(StoreCheckSchedule schedule, TimeProvider? clock = null) => UsageApi.Create(services =>
    {
        services.RemoveAll<IRecipeRepository>();
        services.AddSingleton<IRecipeRepository>(new InMemoryRecipeRepository
        {
            BeforeCount = _ =>
            {
                Interlocked.Increment(ref _reads);
                return _down ? Task.FromException(Unavailable()) : Task.CompletedTask;
            },
        });
        services.RemoveAll<StoreCheckSchedule>();
        services.AddSingleton(schedule);
        if (clock is not null)
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton(clock);
        }
    });

    private static StoreFailureSignal Signal(TestApi api) => api.Services.GetRequiredService<StoreFailureSignal>();

    private static Task UntilAsync(TestApi api, string value) =>
        UsageApi.UntilAsync(() => api.Services.GetRequiredService<StoreCheckResult>().Value == value);

    private static async Task<string> HealthAsync(TestApi api)
    {
        using var response = await api.Client.GetAsync("/api/health");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadAsStringAsync();
    }

    [Fact]
    public async Task A_healthy_database_is_asked_once_at_the_start_and_never_again()
    {
        using var api = Api(Fast);
        await UntilAsync(api, StoreCheckResult.Ok);

        // The timer of the other watch would have asked many times by now.
        for (var i = 0; i < 50; i++)
        {
            await HealthAsync(api);
            await Task.Delay(10);
        }

        Assert.Equal(1, Reads);
    }

    [Fact]
    public async Task An_outage_that_a_request_runs_into_shows_and_ends_by_itself()
    {
        using var api = Api(Fast);
        await UntilAsync(api, StoreCheckResult.Ok);
        _down = true;
        Signal(api).Notice(Unavailable());

        await UntilAsync(api, StoreCheckResult.Failed);
        Assert.Contains("\"status\":\"unavailable\"", await HealthAsync(api), StringComparison.Ordinal);
        await UsageApi.UntilAsync(() => api.ErrorLogs().Count > 0);
        var error = Assert.Single(api.ErrorLogs());
        Assert.Equal(
            "The recipe store stopped answering (3 attempts failed, the last with RecipeStoreException, PostgresException 57P01); asking again every 0 to 1800 s until it does",
            error.Message);
        Assert.Null(error.Exception);

        _down = false;
        await UntilAsync(api, StoreCheckResult.Ok);
        Assert.Contains("\"status\":\"ok\"", await HealthAsync(api), StringComparison.Ordinal);
    }

    /// <summary>The second is a host name that cannot be looked up, which no driver's exception is around.</summary>
    [Theory]
    [InlineData(true, "PostgresException 57P01")]
    [InlineData(false, "SocketException")]
    public async Task A_start_without_the_database_logs_types_and_codes_only(bool fromTheDriver, string cause)
    {
        var error = fromTheDriver ? Unavailable() : new RecipeStoreException(
            RecipeStoreFailureKind.Unavailable, null, null, new System.Net.Sockets.SocketException(11001, "secret-host"));
        using var api = UsageApi.Create(services =>
        {
            services.RemoveAll<IRecipeRepository>();
            services.AddSingleton<IRecipeRepository>(new InMemoryRecipeRepository { BeforeCount = _ => Task.FromException(error) });
            services.RemoveAll<StoreCheckSchedule>();
            services.AddSingleton(Fast with { SlowRetryInterval = TimeSpan.FromMinutes(1) });
        });

        await UsageApi.UntilAsync(() => api.ErrorLogs().Count > 0);

        var entry = Assert.Single(api.ErrorLogs());
        Assert.Equal(
            $"Start-up store check failed: the recipe store did not answer in 3 attempts (RecipeStoreException, {cause}); asking again every 60 to 1800 s until it does",
            entry.Message);
        Assert.Null(entry.Exception);
    }

    /// <summary>Through the real exception handler, not by calling the signal.</summary>
    [Fact]
    public async Task A_request_that_gets_a_503_starts_the_attempts()
    {
        using var api = UsageApi.Create(services =>
        {
            services.RemoveAll<StoreCheckSchedule>();
            services.AddSingleton(Fast);
        });
        await UntilAsync(api, StoreCheckResult.Ok);
        api.Repository.FailWith = Unavailable();

        using var response = await api.Client.GetAsync("/api/recipes/r-1");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        await UntilAsync(api, StoreCheckResult.Failed);
    }

    [Fact]
    public async Task One_failed_request_while_the_database_answers_changes_nothing()
    {
        using var api = Api(Fast);
        await UntilAsync(api, StoreCheckResult.Ok);

        Signal(api).Notice(Unavailable());

        await UsageApi.UntilAsync(() => Reads == 2);
        Assert.Contains("\"status\":\"ok\"", await HealthAsync(api), StringComparison.Ordinal);
        Assert.Empty(api.ErrorLogs());
    }

    [Fact]
    public async Task Requests_that_go_on_failing_cause_one_round_per_interval()
    {
        using var api = Api(Fast with { SlowRetryInterval = TimeSpan.FromHours(1) });
        await UntilAsync(api, StoreCheckResult.Ok);

        for (var i = 0; i < 200; i++)
        {
            Signal(api).Notice(Unavailable());
            await Task.Delay(1);
        }

        await UsageApi.UntilAsync(() => Reads == 2);
        await Task.Delay(200);
        Assert.Equal(2, Reads);
    }

    [Fact]
    public async Task What_is_no_outage_starts_nothing()
    {
        using var api = Api(Fast);
        await UntilAsync(api, StoreCheckResult.Ok);

        Signal(api).Notice(Unavailable(RecipeStoreFailureKind.Throttled));
        Signal(api).Notice(new InvalidOperationException());
        Signal(api).Notice(null);

        await Task.Delay(200);
        Assert.Equal(1, Reads);
    }

    /// <summary>A long time without the database: the waits double from a minute to half an hour and stay there.</summary>
    [Fact]
    public async Task The_attempts_get_rarer_down_to_two_an_hour()
    {
        var clock = new ImpatientClock();
        using var api = Api(StoreCheckSchedule.Postgres, clock);
        await UntilAsync(api, StoreCheckResult.Ok);
        _down = true;
        Signal(api).Notice(Unavailable());

        await UsageApi.UntilAsync(() => clock.Waits.Count(w => w == TimeSpan.FromMinutes(30)) >= 3);

        int[] expected = [2, 5, 10, 60, 120, 240, 480, 960, 1800, 1800, 1800];
        Assert.Equal(expected, clock.Waits.Select(w => (int)w.TotalSeconds).Where(expected.Contains).Take(expected.Length));
        _down = false;
        await UntilAsync(api, StoreCheckResult.Ok);
    }

    [Fact]
    public void The_start_up_check_backs_off_too_and_nothing_overflows()
    {
        Assert.Equal(
            [60, 120, 240, 480, 960, 1800, 1800],
            Enumerable.Range(0, 7).Select(i => StoreCheckSchedule.Postgres.SlowRetryDelay(i).TotalSeconds));
        Assert.Equal(TimeSpan.FromMinutes(30), StoreCheckSchedule.Postgres.SlowRetryDelay(int.MaxValue));
        Assert.Equal("60 to 1800", StoreCheckSchedule.Postgres.SlowRetrySeconds);
    }

    [Fact]
    public void The_other_databases_keep_their_minute_and_their_log_text()
    {
        Assert.All([0, 1, 1000], i => Assert.Equal(TimeSpan.FromSeconds(60), StoreCheckSchedule.Default.SlowRetryDelay(i)));
        Assert.Equal(60.0, StoreCheckSchedule.Default.SlowRetrySeconds);
        Assert.Null(StoreCheckSchedule.Default.LongestSlowRetryInterval);
    }

    [Theory]
    [InlineData(DatabaseProvider.Postgres, typeof(StoreFailureWatch))]
    [InlineData(DatabaseProvider.Cosmos, typeof(StoreOutageWatch))]
    [InlineData(DatabaseProvider.LocalFile, typeof(StoreOutageWatch))]
    public void The_database_decides_which_watch_runs(DatabaseProvider provider, Type watch)
    {
        using var api = UsageApi.Create(provider: provider);

        var ours = api.Services.GetServices<IHostedService>().Select(s => s.GetType()).Where(t => t.Assembly == watch.Assembly);
        Assert.Equal([typeof(StartupStoreCheck), watch], ours);
        Assert.Same(
            provider == DatabaseProvider.Postgres ? StoreCheckSchedule.Postgres : StoreCheckSchedule.Default,
            api.Services.GetRequiredService<StoreCheckSchedule>());
    }

    /// <summary>Real time, but every wait is over at once; remembers how long each should have been.</summary>
    private sealed class ImpatientClock : TimeProvider
    {
        private readonly List<TimeSpan> _waits = [];

        public IReadOnlyList<TimeSpan> Waits
        {
            get
            {
                lock (_waits)
                {
                    return [.. _waits];
                }
            }
        }

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            lock (_waits)
            {
                _waits.Add(dueTime);
            }

            return base.CreateTimer(callback, state, TimeSpan.FromMilliseconds(1), period);
        }
    }
}
