using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using RecipeVault.Application.Sharing;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Whoever asks for answers and does not read them must not keep others waiting for a turn (CallerTurns): by then
/// nothing more is read from the database. On Kestrel and over sockets, because only there an answer can stall.
/// </summary>
public sealed class StalledDownloadTests
{
    private int _reads;

    private TestApi Api()
    {
        var api = UsageApi.Create(
            services =>
            {
                services.Configure<SharingOptions>(o => o.ReportEmail = SharingApi.ReportEmail);
                services.RemoveAll<ShareLinkFilter>();
                services.AddSingleton<ShareLinkFilter>();
            },
            onKestrel: true);

        // 8 MB, far more than the buffers between the two ends hold. In many steps, because an answer is sent while it
        // is written only between them: one long text is handed over whole, and then nothing waits for it.
        api.Repository.Add(InMemoryRecipeRepository.Sample(DailyByteApi.Me, "large") with { Steps = [.. Enumerable.Repeat(new string('s', 2000), 4000)] });
        DailyByteApi.AddRecipe(api, "small", 1);
        return api;
    }

    /// <summary>More of them than there are turns: each keeps room for the largest recipe, of 40 MB for all visitors.</summary>
    [Fact]
    public async Task One_address_does_not_close_shared_links_for_the_others()
    {
        using var api = Api();
        var (large, small) = (await SharingApi.TurnOn(api, "large"), await SharingApi.TurnOn(api, "small"));
        api.Repository.BeforeGetForUpdate = (_, _) =>
        {
            Interlocked.Increment(ref _reads);
            return Task.CompletedTask;
        };
        var body = JsonSerializer.Serialize(new { token = large });
        await StallAsync(
            api,
            count: 30,
            atLeast: 20,
            $"POST /api/shared HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nX-Forwarded-For: 203.0.113.9\r\nContent-Length: {body.Length}\r\n\r\n{body}",
            () => SharingApi.Open(api, small, "198.51.100.1"));
    }

    /// <summary>A whole list keeps room for a whole account, so two are as many as one user has turns for.</summary>
    [Fact]
    public async Task One_user_can_go_on_beside_lists_that_are_not_read()
    {
        using var api = Api();
        api.Repository.BeforeList = _ =>
        {
            Interlocked.Increment(ref _reads);
            return Task.CompletedTask;
        };
        await StallAsync(api, count: 2, atLeast: 2, "GET /api/recipes HTTP/1.1\r\nHost: localhost\r\n\r\n", () => api.Client.GetAsync("/api/recipes?q=nothing-has-this"));
    }

    private async Task StallAsync(TestApi api, int count, int atLeast, string request, Func<Task<HttpResponseMessage>> next)
    {
        var stalled = new List<TcpClient>();
        try
        {
            for (var i = 0; i < count; i++)
            {
                var client = new TcpClient { ReceiveBufferSize = 4096 };
                stalled.Add(client);
                await client.ConnectAsync(IPAddress.Loopback, api.Client.BaseAddress!.Port);
                await client.GetStream().WriteAsync(Encoding.ASCII.GetBytes(request));
            }

            await UsageApi.UntilAsync(() => Volatile.Read(ref _reads) >= atLeast);
            await Task.Delay(500);

            var time = Stopwatch.StartNew();
            using var answer = await next();

            Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
            Assert.InRange(time.Elapsed, TimeSpan.Zero, TimeSpan.FromSeconds(5));
        }
        finally
        {
            foreach (var client in stalled)
            {
                // Hung up at once, so that the app does not wait for them when it stops.
                client.LingerState = new LingerOption(true, 0);
                client.Dispose();
            }
        }
    }
}
