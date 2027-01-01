using System.Net;
using System.Net.Sockets;
using System.Text;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary><c>HEAD /api/health</c>, which uptime monitors use: the answer GET gives, without its body.</summary>
public sealed class HealthHeadTests
{
    [Fact]
    public async Task Head_answers_an_anonymous_caller_like_get()
    {
        using var api = TestApi.Create("Production");

        using var get = await api.Client.GetAsync("/api/health");
        using var head = await api.Client.SendAsync(new HttpRequestMessage(HttpMethod.Head, "/api/health"));

        Assert.Equal(HttpStatusCode.OK, head.StatusCode);
        Assert.Equal(get.Content.Headers.ContentType, head.Content.Headers.ContentType);
        Assert.Equal(get.Headers.GetValues("X-Build"), head.Headers.GetValues("X-Build"));
        Assert.True(head.Headers.Contains("X-Store-Check"));
    }

    /// <summary>
    /// On Kestrel, the server the app runs on, and read from the socket: it is the server that leaves
    /// the body out, the in-memory test server does not, and an HTTP client would hide one.
    /// </summary>
    [Theory]
    [InlineData("identity")]
    [InlineData("br")]
    public async Task Head_has_no_body_on_the_real_server(string encoding)
    {
        var unused = Path.Combine(Path.GetTempPath(), "rv-unused-" + Guid.NewGuid().ToString("N"), "recipes.json");
        using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(host =>
        {
            host.UseEnvironment("Production");
            host.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Cosmos:Endpoint"] = "",
                ["WEBSITE_SITE_NAME"] = "",
                ["LocalStore:FilePath"] = unused,
            }));
        });
        factory.UseKestrelOnFreePort();
        factory.StartServer();

        var get = await ExchangeAsync(factory.ClientOptions.BaseAddress.Port, "GET", encoding);
        var head = await ExchangeAsync(factory.ClientOptions.BaseAddress.Port, "HEAD", encoding);

        Assert.StartsWith("HTTP/1.1 200 ", get, StringComparison.Ordinal);
        Assert.True(get.IndexOf("\r\n\r\n", StringComparison.Ordinal) < get.Length - 4, "GET must have a body to leave out.");
        Assert.StartsWith("HTTP/1.1 200 ", head, StringComparison.Ordinal);
        Assert.Equal(head.Length - 4, head.IndexOf("\r\n\r\n", StringComparison.Ordinal));
        Assert.Contains("X-Store-Check: ", head, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("POST")]
    [InlineData("DELETE")]
    public async Task Other_methods_are_still_refused(string method)
    {
        using var api = TestApi.Create("Production");

        using var response = await api.Client.SendAsync(new HttpRequestMessage(new HttpMethod(method), "/api/health"));

        Assert.False(response.IsSuccessStatusCode);
    }

    /// <summary>One request on a connection of its own, and every byte that came back.</summary>
    private static async Task<string> ExchangeAsync(int port, string method, string encoding)
    {
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, port, limit.Token);
        await using var stream = client.GetStream();
        await stream.WriteAsync(
            Encoding.ASCII.GetBytes(
                $"{method} /api/health HTTP/1.1\r\nHost: localhost\r\nAccept-Encoding: {encoding}\r\nConnection: close\r\n\r\n"),
            limit.Token);
        using var reader = new StreamReader(stream, Encoding.Latin1);
        return await reader.ReadToEndAsync(limit.Token);
    }
}
