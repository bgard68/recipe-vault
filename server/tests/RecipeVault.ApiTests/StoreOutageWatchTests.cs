using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// An outage that begins after the store had answered, as <c>/api/health</c> shows it to an uptime
/// monitor (which looks for the exact text <c>"status":"ok"</c>), to the workflows (the header) and
/// to the web app, which needs the 200 and the storage to start.
/// </summary>
public sealed class StoreOutageWatchTests
{
    private const string MonitoredText = "\"status\":\"ok\"";
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan Never = TimeSpan.FromHours(1);

    /// <summary>Three quick attempts, a slow one and a recheck, all as soon as possible.</summary>
    private static readonly StoreCheckSchedule Fast =
        new(TimeSpan.FromSeconds(30), [TimeSpan.Zero, TimeSpan.Zero], TimeSpan.FromMilliseconds(1))
        {
            RecheckInterval = TimeSpan.FromMilliseconds(1),
        };

    private int _reads;

    /// <summary>What the store does on its nth read, from 1.</summary>
    private Func<int, Task> _onRead = _ => Task.CompletedTask;

    private int Reads => Volatile.Read(ref _reads);

    private TestApi Api(StoreCheckSchedule schedule) => TestApi.LocalDevWith(services =>
    {
        services.RemoveAll<IRecipeRepository>();
        services.AddSingleton<IRecipeRepository>(new InMemoryRecipeRepository
        {
            BeforeCount = _ => Volatile.Read(ref _onRead)(Interlocked.Increment(ref _reads)),
        });
        services.RemoveAll<StoreCheckSchedule>();
        services.AddSingleton(schedule);
    });

    private static async Task UntilAsync(Func<bool> condition)
    {
        var deadline = DateTime.UtcNow + Patience;
        while (!condition())
        {
            Assert.True(DateTime.UtcNow < deadline, "It did not happen in time.");
            await Task.Delay(5);
        }
    }

    private static Task UntilAsync(TestApi api, string value) =>
        UntilAsync(() => api.Services.GetRequiredService<StoreCheckResult>().Value == value);

    private static async Task<(string Header, string Body)> HealthAsync(TestApi api)
    {
        using var response = await api.Client.GetAsync("/api/health");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (Assert.Single(response.Headers.GetValues("X-Store-Check")), await response.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task A_later_outage_shows_and_ends_by_itself()
    {
        var down = false;
        _onRead = _ => Volatile.Read(ref down) ? throw new HttpRequestException("secret-host refused") : Task.CompletedTask;
        using var api = Api(Fast);
        await UntilAsync(api, StoreCheckResult.Ok);
        var healthy = await HealthAsync(api);
        Assert.Contains(MonitoredText, healthy.Body, StringComparison.Ordinal);

        Volatile.Write(ref down, true);
        await UntilAsync(api, StoreCheckResult.Failed);
        var (header, body) = await HealthAsync(api);

        Assert.Equal("failed", header);
        Assert.DoesNotContain(MonitoredText, body, StringComparison.Ordinal);

        // Nothing else changes, for the web app to start with and for a stranger to learn from.
        Assert.Equal(healthy.Body, body.Replace("\"unavailable\"", "\"ok\"", StringComparison.Ordinal));

        Volatile.Write(ref down, false);
        await UntilAsync(api, StoreCheckResult.Ok);
        Assert.Equal(healthy, await HealthAsync(api));

        // However many attempts the outage took: one error and one recovery.
        await UntilAsync(() => WatchLogs(api).Any(r => r.Message.Contains("answers again", StringComparison.Ordinal)));
        Assert.Single(WatchLogs(api), r => r.Level >= LogLevel.Warning);
    }

    [Fact]
    public async Task Fewer_failures_in_a_row_than_the_quick_attempts_never_show()
    {
        // The first read answers, and then two of every three fail: a third attempt always gets an answer.
        _onRead = read => read == 1 || read % 3 == 2 ? Task.CompletedTask : throw new TimeoutException("slow");
        using var api = Api(Fast);

        await UntilAsync(() => Reads >= 30);

        Assert.Contains(MonitoredText, (await HealthAsync(api)).Body, StringComparison.Ordinal);
        Assert.Empty(api.ErrorLogs());
    }

    [Fact]
    public async Task A_failed_attempt_is_logged_by_the_types_of_the_error_and_its_cause_alone()
    {
        _onRead = read => read == 2
            ? throw new RecipeStoreException(
                RecipeStoreFailureKind.Unavailable, null, "secret-activity", new HttpRequestException("secret-host refused"))
            : Task.CompletedTask;
        using var api = Api(Fast);

        await UntilAsync(() => Reads >= 3);

        var entry = Assert.Single(WatchLogs(api));
        Assert.Equal("Store check: attempt 1 failed (RecipeStoreException, cause HttpRequestException); trying again", entry.Message);
        Assert.Null(entry.Exception);
    }

    [Fact]
    public async Task Health_requests_never_read_the_store_or_wait_for_a_check()
    {
        // The recheck starts and never gets its answer.
        var hanging = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _onRead = read => read == 1 ? Task.CompletedTask : hanging.Task;
        using var api = Api(Fast);
        await UntilAsync(() => Reads == 2);

        for (var i = 0; i < 20; i++)
        {
            Assert.Equal("ok", (await HealthAsync(api).WaitAsync(Patience)).Header);
        }

        Assert.Equal(2, Reads);
        hanging.SetResult();
    }

    /// <summary>
    /// The start-up check goes on asking, not the watch. The body says so too: after a restart in the
    /// middle of an outage, "ok" would look like a recovery to the uptime monitor.
    /// </summary>
    [Fact]
    public async Task A_store_never_reached_since_start_up_is_left_to_the_start_up_check()
    {
        _onRead = _ => throw new IOException("down");
        using var api = Api(Fast with { SlowRetryInterval = Never });
        await UntilAsync(api, StoreCheckResult.Failed);

        // Many recheck intervals.
        await Task.Delay(100);

        var (header, body) = await HealthAsync(api);
        Assert.Equal("failed", header);
        Assert.DoesNotContain(MonitoredText, body, StringComparison.Ordinal);
        Assert.Equal(3, Reads);
        Assert.Empty(WatchLogs(api));
    }

    [Fact]
    public async Task An_outage_after_a_slow_start_shows_too()
    {
        var down = true;
        _onRead = _ => Volatile.Read(ref down) ? throw new IOException("down") : Task.CompletedTask;
        using var api = Api(Fast);
        await UntilAsync(api, StoreCheckResult.Failed);
        Volatile.Write(ref down, false);
        await UntilAsync(api, StoreCheckResult.Ok);

        Volatile.Write(ref down, true);
        await UntilAsync(api, StoreCheckResult.Failed);

        Assert.DoesNotContain(MonitoredText, (await HealthAsync(api)).Body, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Shutting_down_ends_the_watch_at_once()
    {
        var result = new StoreCheckResult();
        result.Set(StoreCheckResult.Ok);
        var logs = new FakeLogger<StoreOutageWatch>();
        using var watch = new StoreOutageWatch(
            new StoreProbe(new InMemoryRecipeRepository()), result, Fast with { RecheckInterval = Never }, logs);
        await watch.StartAsync(CancellationToken.None);

        await watch.StopAsync(CancellationToken.None).WaitAsync(Patience);

        Assert.True(watch.ExecuteTask!.IsCanceled);
        Assert.Equal(StoreCheckResult.Ok, result.Value);
        Assert.Empty(logs.Collector.GetSnapshot());
    }

    [Fact]
    public void A_healthy_store_is_asked_every_five_minutes() =>
        Assert.Equal(TimeSpan.FromMinutes(5), StoreCheckSchedule.Default.RecheckInterval);

    private static List<FakeLogRecord> WatchLogs(TestApi api) =>
        api.Logs.GetSnapshot().Where(r => r.Category == typeof(StoreOutageWatch).FullName).ToList();
}
