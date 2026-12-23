using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The store check at process start and how /api/health reports it: in the X-Store-Check header,
/// and as "unavailable" instead of "ok" in the body once the check has failed. The 200 and the rest
/// of the body never change, and no request ever reads the store itself. X-Build names the running commit.
/// </summary>
public sealed class StartupStoreCheckTests
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    /// <summary>Three quick attempts at once, then none for longer than any test runs.</summary>
    private static readonly StoreCheckSchedule Quick =
        new(TimeSpan.FromSeconds(30), [TimeSpan.Zero, TimeSpan.Zero], SlowRetryInterval: TimeSpan.FromHours(1));

    /// <summary>The API over <paramref name="store"/>, which is in place before the check starts.</summary>
    private static TestApi Api(InMemoryRecipeRepository store, StoreCheckSchedule schedule) =>
        TestApi.LocalDevWith(services =>
        {
            services.RemoveAll<IRecipeRepository>();
            services.AddSingleton<IRecipeRepository>(store);
            services.RemoveAll<StoreCheckSchedule>();
            services.AddSingleton(schedule);
        });

    /// <summary>The X-Store-Check value of the health response, checked to be a 200 whose status agrees with it.</summary>
    private static async Task<string> StoreCheckAsync(TestApi api)
    {
        var response = await api.Client.GetAsync("/api/health");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["status", "storage", "authMode", "authenticated"], body.EnumerateObject().Select(p => p.Name));
        var storeCheck = Assert.Single(response.Headers.GetValues("X-Store-Check"));
        Assert.Equal(storeCheck == "failed" ? "unavailable" : "ok", body.GetProperty("status").GetString());
        return storeCheck;
    }

    private static async Task<string> FinishedCheckAsync(TestApi api)
    {
        // The check runs beside the requests, so its result can land a moment after start-up.
        var result = api.Services.GetRequiredService<StoreCheckResult>();
        await WhileAsync(() => result.Value == StoreCheckResult.Pending);
        return await StoreCheckAsync(api);
    }

    /// <summary>Waits while <paramref name="condition"/> holds, giving up after <see cref="Patience"/>.</summary>
    private static async Task WhileAsync(Func<bool> condition)
    {
        var deadline = DateTime.UtcNow + Patience;
        while (condition() && DateTime.UtcNow < deadline)
        {
            await Task.Delay(10);
        }
    }

    [Fact]
    public async Task A_store_that_answers_is_ok_after_one_read_however_often_health_is_asked()
    {
        var reads = 0;
        var store = new InMemoryRecipeRepository
        {
            BeforeCount = _ =>
            {
                Interlocked.Increment(ref reads);
                return Task.CompletedTask;
            },
        };
        using var api = Api(store, Quick);
        Assert.Equal("ok", await FinishedCheckAsync(api));

        // Any read of the store by a health request would now fail it.
        store.FailWith = new InvalidOperationException("the store was read");
        for (var i = 0; i < 5; i++)
        {
            Assert.Equal("ok", await StoreCheckAsync(api));
        }

        Assert.Equal(1, reads);
    }

    [Fact]
    public async Task A_store_that_never_answers_is_failed_after_the_last_attempt_with_no_detail()
    {
        var reads = 0;
        var store = new InMemoryRecipeRepository
        {
            BeforeCount = _ =>
            {
                Interlocked.Increment(ref reads);
                throw new HttpRequestException("secret-host.documents.azure.com refused");
            },
        };
        using var api = Api(store, Quick);

        Assert.Equal("failed", await FinishedCheckAsync(api));

        Assert.Equal(3, reads);
        var response = await api.Client.GetAsync("/api/health");
        Assert.DoesNotContain("secret-host", response.Headers.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("secret-host", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.IsType<HttpRequestException>(Assert.Single(api.ErrorLogs()).Exception);

        // Still three: the health requests read nothing, and the next attempt waits its interval.
        Assert.Equal(3, reads);
    }

    [Fact]
    public async Task A_store_that_comes_back_turns_failed_into_ok_and_ends_the_check()
    {
        var reads = 0;
        var answering = false;
        var manyFailures = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var store = new InMemoryRecipeRepository
        {
            BeforeCount = _ =>
            {
                if (Interlocked.Increment(ref reads) == 20)
                {
                    manyFailures.SetResult();
                }

                return Volatile.Read(ref answering) ? Task.CompletedTask : Task.FromException(new IOException("down"));
            },
        };
        using var api = Api(store, Quick with { SlowRetryInterval = TimeSpan.FromMilliseconds(1) });
        var check = Assert.Single(api.Services.GetServices<IHostedService>().OfType<StartupStoreCheck>());

        // Still failed, and still running, long after the three quick attempts.
        await manyFailures.Task.WaitAsync(Patience);
        Assert.Equal("failed", await StoreCheckAsync(api));

        Volatile.Write(ref answering, true);
        await check.ExecuteTask!.WaitAsync(Patience);
        Assert.Equal("ok", await StoreCheckAsync(api));

        // However long the outage: two quick failures, the one error and the recovery.
        var logs = api.Logs.GetSnapshot().Where(r => r.Category == typeof(StartupStoreCheck).FullName).ToList();
        Assert.Equal(
            [LogLevel.Information, LogLevel.Information, LogLevel.Error, LogLevel.Information],
            logs.Select(r => r.Level));
        Assert.Contains("answered", logs[^1].Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Shutting_down_between_slow_attempts_ends_the_check_at_once()
    {
        var logs = new FakeLogger<StartupStoreCheck>();
        var result = new StoreCheckResult();
        var store = new InMemoryRecipeRepository { FailWith = new IOException("down") };
        using var check = new StartupStoreCheck(new StoreProbe(store), result, Quick, logs);
        await check.StartAsync(CancellationToken.None);
        await WhileAsync(() => result.Value == StoreCheckResult.Pending);

        await check.StopAsync(CancellationToken.None).WaitAsync(Patience);

        Assert.True(check.ExecuteTask!.IsCanceled);
        Assert.Equal(StoreCheckResult.Failed, result.Value);
        Assert.Single(logs.Collector.GetSnapshot(), r => r.Level >= LogLevel.Warning);
    }

    [Fact]
    public async Task A_store_that_answers_on_a_retry_is_ok()
    {
        var reads = 0;
        var store = new InMemoryRecipeRepository
        {
            BeforeCount = _ => Interlocked.Increment(ref reads) < 3
                ? Task.FromException(new IOException("not yet"))
                : Task.CompletedTask,
        };
        using var api = Api(store, Quick);

        Assert.Equal("ok", await FinishedCheckAsync(api));
        Assert.Equal(3, reads);
        Assert.Empty(api.ErrorLogs());
    }

    [Fact]
    public async Task A_failed_attempt_is_logged_by_the_types_of_the_error_and_its_cause_alone()
    {
        var reads = 0;
        var store = new InMemoryRecipeRepository
        {
            BeforeCount = _ => Interlocked.Increment(ref reads) == 1
                ? Task.FromException(new RecipeStoreException(
                    RecipeStoreFailureKind.Unavailable, null, "secret-activity", new HttpRequestException("secret-host refused")))
                : Task.CompletedTask,
        };
        using var api = Api(store, Quick);

        Assert.Equal("ok", await FinishedCheckAsync(api));

        var entry = Assert.Single(api.Logs.GetSnapshot(), r => r.Message.Contains("trying again", StringComparison.Ordinal));
        Assert.Equal(
            "Start-up store check: attempt 1 failed (RecipeStoreException, cause HttpRequestException); trying again",
            entry.Message);
        Assert.Null(entry.Exception);
    }

    [Fact]
    public async Task Start_up_does_not_wait_for_the_check_which_is_pending_until_the_store_answers()
    {
        var answer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var api = Api(new InMemoryRecipeRepository { BeforeCount = _ => answer.Task }, Quick);

        Assert.Equal("pending", await StoreCheckAsync(api));

        answer.SetResult();
        Assert.Equal("ok", await FinishedCheckAsync(api));
    }

    [Fact]
    public async Task An_attempt_ends_on_time_even_if_the_store_ignores_cancellation()
    {
        var never = new TaskCompletionSource();
        var schedule = new StoreCheckSchedule(TimeSpan.FromMilliseconds(50), [TimeSpan.Zero], TimeSpan.FromHours(1));
        using var api = Api(new InMemoryRecipeRepository { BeforeCount = _ => never.Task }, schedule);

        Assert.Equal("failed", await FinishedCheckAsync(api));
    }

    [Fact]
    public async Task Shutting_down_cancels_the_check_without_calling_it_failed()
    {
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var readToken = CancellationToken.None;
        var store = new InMemoryRecipeRepository
        {
            BeforeCount = async token =>
            {
                readToken = token;
                started.SetResult();
                await Task.Delay(Timeout.Infinite, token);
            },
        };
        var result = new StoreCheckResult();
        var logs = new FakeLogger<StartupStoreCheck>();
        using var check = new StartupStoreCheck(new StoreProbe(store), result, Quick, logs);
        await check.StartAsync(CancellationToken.None);
        await started.Task.WaitAsync(TimeSpan.FromSeconds(30));

        await check.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(30));

        // The token itself, not a callback on it: the check can end before every callback has run.
        Assert.True(readToken.IsCancellationRequested);
        Assert.Equal(StoreCheckResult.Pending, result.Value);
        Assert.DoesNotContain(logs.Collector.GetSnapshot(), r => r.Level >= LogLevel.Warning);
    }

    [Fact]
    public async Task Anonymous_health_requests_get_both_headers()
    {
        using var api = TestApi.Create("Production");

        Assert.Equal("ok", await FinishedCheckAsync(api));

        var response = await api.Client.GetAsync("/api/health");
        Assert.Equal(BuildInfo.Commit, Assert.Single(response.Headers.GetValues("X-Build")));
    }

    /// <summary>
    /// The deploy's own time limit, read from its workflow, leaves room for every quick attempt to
    /// time out and for the first slow one to answer, with two minutes over for the new build to
    /// replace the old one and start. An outage that lasts longer than that still fails the deploy.
    /// </summary>
    [Fact]
    public void The_shipped_quick_attempts_and_the_first_slow_one_fit_in_the_deploys_health_check()
    {
        var schedule = StoreCheckSchedule.Default;
        var quick = schedule.AttemptTimeout * (schedule.RetryDelays.Count + 1)
            + schedule.RetryDelays.Aggregate(TimeSpan.Zero, (sum, delay) => sum + delay);
        var firstSlow = quick + schedule.SlowRetryInterval + schedule.AttemptTimeout;

        Assert.Equal(TimeSpan.FromSeconds(77), quick);
        Assert.Equal(TimeSpan.FromSeconds(60), schedule.SlowRetryInterval);
        Assert.InRange(firstSlow, TimeSpan.Zero, DeployHealthCheckLimit() - TimeSpan.FromMinutes(2));
    }

    /// <summary><c>limit_seconds</c> in deploy-api.yml's health check.</summary>
    private static TimeSpan DeployHealthCheckLimit()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            var workflow = Path.Combine(directory.FullName, ".github", "workflows", "deploy-api.yml");
            if (File.Exists(workflow))
            {
                var limit = Assert.Single(Regex.Matches(File.ReadAllText(workflow), @"^\s*limit_seconds=(\d+)\s*$", RegexOptions.Multiline));
                return TimeSpan.FromSeconds(int.Parse(limit.Groups[1].Value, CultureInfo.InvariantCulture));
            }
        }

        throw new FileNotFoundException($"No .github/workflows/deploy-api.yml above {AppContext.BaseDirectory}.");
    }

    [Theory]
    [InlineData("1.0.0+0123456789abcdef0123456789abcdef01234567", "0123456789abcdef0123456789abcdef01234567")]
    [InlineData("1.0.0", "unknown")]
    [InlineData("1.0.0+", "unknown")]
    [InlineData("1.0.0+0123456", "unknown")]
    [InlineData("1.0.0+0123456789abcdef0123456789abcdef01234567\n", "unknown")]
    [InlineData("1.0.0+0123456789abcdef0123456789abcdef0123456\r\nX-Injected: 1", "unknown")]
    [InlineData("", "unknown")]
    [InlineData(null, "unknown")]
    public void The_build_header_is_a_whole_commit_sha_or_unknown(string? version, string expected) =>
        Assert.Equal(expected, BuildInfo.CommitFrom(version));
}
