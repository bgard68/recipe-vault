using System.Buffers;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The byte meter on Kestrel, the server the app runs on, read from the socket: every way a handler can
/// write is counted and still arrives, and a cut closes the connection before the end of the answer.
/// </summary>
public sealed class ResponseByteMeterTests : IAsyncDisposable
{
    private const int Headers = DailyByteBudget.HeaderBytesPerAnswer;

    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    private readonly string _file = Path.Combine(Path.GetTempPath(), "rv-meter-" + Guid.NewGuid().ToString("N"));
    private readonly TaskCompletionSource _handlerEnded = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private WebApplication? _app;

    public async ValueTask DisposeAsync()
    {
        if (_app is not null)
        {
            await _app.DisposeAsync();
        }

        File.Delete(_file);
    }

    private long Used => _app!.Services.GetRequiredService<DailyByteBudget>().UsedByApp;

    private async Task StartAsync(RequestDelegate handler)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Production" });
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Services.AddSingleton<TimeProvider>(new MovableClock(DailyByteApi.LateEvening));
        builder.Services.AddRecipeVaultDailyByteBudget();
        builder.Services.Configure<DailyByteOptions>(o => (o.Enabled, o.SharedRefuseMegabytes, o.SharedCutMegabytes) = (true, 1, 2));
        _app = builder.Build();
        _app.UseRecipeVaultByteMeter();
        _app.UseRecipeVaultDailyByteBudget();
        _app.MapMethods("/", ["GET", "HEAD"], async context =>
        {
            try
            {
                await handler(context);
            }
            finally
            {
                _handlerEnded.TrySetResult();
            }
        }).WithMetadata(new DailyByteLimit(DailyByteKind.Shared));
        await _app.StartAsync();
    }

    private async Task<string> ExchangeAsync(string method = "GET")
    {
        using var limit = new CancellationTokenSource(Patience);
        using var client = await SendAsync(method, limit.Token);
        using var received = new MemoryStream();
        try
        {
            await client.GetStream().CopyToAsync(received, limit.Token);
        }
        catch (IOException)
        {
            // A cut resets the connection. What arrived before that is what the test is about.
        }

        return Encoding.Latin1.GetString(received.ToArray());
    }

    private async Task<TcpClient> SendAsync(string method, CancellationToken cancellationToken)
    {
        var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, new Uri(_app!.Urls.Single()).Port, cancellationToken);
        await client.GetStream().WriteAsync(
            Encoding.ASCII.GetBytes($"{method} / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"), cancellationToken);
        return client;
    }

    public static TheoryData<string> Ways => ["stream", "span", "writer", "unflushed", "file"];

    [Theory]
    [MemberData(nameof(Ways))]
    public async Task Every_way_to_write_is_counted_and_arrives(string way)
    {
        var text = new string('x', 5_000);
        var bytes = Encoding.ASCII.GetBytes(text);
        await File.WriteAllBytesAsync(_file, bytes);
        await StartAsync(async context =>
        {
            context.Response.ContentLength = bytes.Length;
            switch (way)
            {
                case "stream":
                    await context.Response.Body.WriteAsync(bytes);
                    break;
                case "span":
                    context.Features.GetRequiredFeature<IHttpBodyControlFeature>().AllowSynchronousIO = true;
                    context.Response.Body.Write(bytes);
                    break;
                case "writer":
                    await context.Response.BodyWriter.WriteAsync(bytes);
                    break;
                case "unflushed":
                    context.Response.BodyWriter.Write(bytes);
                    break;
                default:
                    await context.Response.SendFileAsync(_file);
                    break;
            }
        });

        var received = await ExchangeAsync();

        Assert.EndsWith("\r\n\r\n" + text, received, StringComparison.Ordinal);
        Assert.Equal(bytes.Length + Headers, Used);
    }

    [Fact]
    public async Task An_answer_to_head_counts_its_headers_only()
    {
        await StartAsync(context => context.Response.WriteAsync(new string('x', 5_000)));

        Assert.StartsWith("HTTP/1.1 200 ", await ExchangeAsync("HEAD"), StringComparison.Ordinal);

        Assert.Equal(Headers, Used);
    }

    [Fact]
    public async Task An_empty_answer_stays_as_it_was()
    {
        await StartAsync(_ => Task.CompletedTask);

        var received = await ExchangeAsync();

        Assert.Contains("Content-Length: 0", received, StringComparison.Ordinal);
        Assert.DoesNotContain("Transfer-Encoding", received, StringComparison.Ordinal);
        Assert.Equal(Headers, Used);
    }

    [Fact]
    public async Task What_was_sent_before_an_exception_counts()
    {
        await StartAsync(async context =>
        {
            await context.Response.WriteAsync("begun");
            throw new InvalidOperationException("Simulated failure after the first byte.");
        });

        var received = await ExchangeAsync();

        Assert.False(received.EndsWith("0\r\n\r\n", StringComparison.Ordinal), "The answer must not look complete.");
        Assert.Equal("begun".Length + Headers, Used);
    }

    [Fact]
    public async Task Past_the_cut_nothing_more_is_sent_and_the_answer_does_not_look_complete()
    {
        var block = new byte[100_000];
        await StartAsync(async context =>
        {
            for (var i = 0; i < 100; i++)
            {
                await context.Response.Body.WriteAsync(block);
            }
        });

        var received = await ExchangeAsync();

        Assert.True(received.Length < 2_000_000, $"{received.Length} bytes arrived.");
        Assert.False(received.EndsWith("0\r\n\r\n", StringComparison.Ordinal), "The answer must not look complete.");
        Assert.InRange(Used, 1_800_000, 2_000_000);
        Assert.StartsWith("HTTP/1.1 429 ", await ExchangeAsync(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_client_that_hangs_up_is_counted_for_what_was_written_and_leaves_the_app_working()
    {
        var hungUp = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await StartAsync(async context =>
        {
            await context.Response.WriteAsync("begun");
            await context.Response.Body.FlushAsync();
            await using var registration = context.RequestAborted.Register(hungUp.SetResult);
            await hungUp.Task.WaitAsync(Patience);
            context.RequestAborted.ThrowIfCancellationRequested();
        });
        using (var client = await SendAsync("GET", CancellationToken.None))
        {
            var first = new byte[1];
            await client.GetStream().ReadExactlyAsync(first);
        }

        await _handlerEnded.Task.WaitAsync(Patience);

        Assert.Equal("begun".Length + Headers, Used);
    }
}
