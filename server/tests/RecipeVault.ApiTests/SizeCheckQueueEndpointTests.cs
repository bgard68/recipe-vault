using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// A save that waited too long to have the user's recipes added up, over HTTP: a 429 that says when
/// to come back, nothing saved, and the same request goes through once the queue moves.
/// </summary>
public sealed class SizeCheckQueueEndpointTests
{
    private const string Me = "local-dev-user";
    private static readonly TimeSpan Soon = TimeSpan.FromSeconds(30);

    [Theory]
    [InlineData("/api/recipes", false)]
    [InlineData("/api/recipes/import", true)]
    public async Task A_save_that_waited_too_long_is_a_429_and_the_same_request_can_be_sent_again(string url, bool import)
    {
        using var api = TestApi.LocalDevBehindCosmosBoundary();
        var clock = new ManualClock();
        var queue = new SizeCheckQueue(clock);
        var open = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var inLine = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        // The in-memory store lists the recipes to add them up; here it waits in the real queue to do so.
        api.Repository.BeforeList = user =>
        {
            var wait = queue.RunAsync(user, () => Task.FromResult(true), CancellationToken.None);
            inLine.TrySetResult();
            return wait;
        };
        var stuck = queue.RunAsync(Me, () => open.Task, CancellationToken.None);

        var first = SendAsync(api, url, import);
        await inLine.Task.WaitAsync(Soon);
        clock.FireTimers();
        using var refused = await first.WaitAsync(Soon);

        Assert.Equal(HttpStatusCode.TooManyRequests, refused.StatusCode);
        Assert.Equal("5", Assert.Single(refused.Headers.GetValues("Retry-After")));
        var body = await refused.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("The service is busy. Please try again shortly.", body.GetProperty("error").GetString());
        Assert.Empty(api.Repository.All);
        Assert.Empty(api.IdempotencyStore.All);
        Assert.Empty(api.ErrorLogs());

        open.SetResult(true);
        await stuck.WaitAsync(Soon);
        using var saved = await SendAsync(api, url, import).WaitAsync(Soon);
        Assert.Equal(HttpStatusCode.Created, saved.StatusCode);
        Assert.False(saved.Headers.Contains("Idempotent-Replayed"));
        Assert.Single(api.Repository.All);
    }

    private static async Task<HttpResponseMessage> SendAsync(TestApi api, string url, bool import)
    {
        var recipe = new { title = "Long", notes = new string('n', 50_000) };
        using var request = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = import ? JsonContent.Create(new[] { recipe }) : JsonContent.Create(recipe),
        };
        request.Headers.Add("Idempotency-Key", "size-queue-key-0001");
        return await api.Client.SendAsync(request);
    }

    /// <summary>A clock whose timers go off only when the test says so.</summary>
    private sealed class ManualClock : TimeProvider
    {
        private readonly List<ManualTimer> _timers = [];

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            var timer = new ManualTimer(callback, state);
            lock (_timers)
            {
                _timers.Add(timer);
            }

            return timer;
        }

        public void FireTimers()
        {
            List<ManualTimer> timers;
            lock (_timers)
            {
                timers = [.. _timers];
            }

            timers.ForEach(t => t.Fire());
        }

        private sealed class ManualTimer(TimerCallback callback, object? state) : ITimer
        {
            private volatile bool _disposed;

            public void Fire()
            {
                if (!_disposed)
                {
                    callback(state);
                }
            }

            public bool Change(TimeSpan dueTime, TimeSpan period) => !_disposed;

            public void Dispose() => _disposed = true;

            public ValueTask DisposeAsync()
            {
                Dispose();
                return ValueTask.CompletedTask;
            }
        }
    }
}
