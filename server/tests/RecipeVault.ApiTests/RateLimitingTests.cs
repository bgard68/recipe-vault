using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Rate limiting per client address (see RateLimitingSetup): budgets, the JSON 429, and how the
/// client is identified behind App Service's front end from X-Forwarded-For.
/// </summary>
public sealed class RateLimitingTests
{
    private static TestApi Api(int permits = 3, int imports = 10) => TestApi.LocalDev(
        ("RateLimiting:PermitsPerMinute", permits.ToString(System.Globalization.CultureInfo.InvariantCulture)),
        ("RateLimiting:ImportsPerMinute", imports.ToString(System.Globalization.CultureInfo.InvariantCulture)));

    private static Task<HttpResponseMessage> Get(TestApi api, string forwardedFor)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/health");
        request.Headers.TryAddWithoutValidation("X-Forwarded-For", forwardedFor);
        return api.Client.SendAsync(request);
    }

    private static Task<HttpResponseMessage> Import(TestApi api, string forwardedFor)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/recipes/import")
        {
            Content = new StringContent("""[{"title":"T"}]""", Encoding.UTF8, "application/json"),
        };
        request.Headers.TryAddWithoutValidation("X-Forwarded-For", forwardedFor);
        return api.Client.SendAsync(request);
    }

    [Fact]
    public async Task Over_the_budget_is_429_in_the_api_error_shape_with_retry_after()
    {
        using var api = Api(permits: 3);
        for (var i = 0; i < 3; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await Get(api, "203.0.113.1")).StatusCode);
        }

        var rejected = await Get(api, "203.0.113.1");

        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);
        Assert.StartsWith("application/json", rejected.Content.Headers.ContentType?.ToString());
        var body = await rejected.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(RateLimitingSetup.TooManyRequestsMessage, body.GetProperty("error").GetString());
        Assert.True(int.Parse(Assert.Single(rejected.Headers.GetValues("Retry-After")), System.Globalization.CultureInfo.InvariantCulture) > 0);
        Assert.Equal("no-store", rejected.Headers.CacheControl?.ToString());
    }

    [Fact]
    public async Task Each_client_address_has_its_own_budget()
    {
        using var api = Api(permits: 3);
        foreach (var client in new[] { "203.0.113.1", "203.0.113.2", "203.0.113.3" })
        {
            for (var i = 0; i < 3; i++)
            {
                Assert.Equal(HttpStatusCode.OK, (await Get(api, client)).StatusCode);
            }
        }
    }

    [Fact]
    public async Task Entries_a_client_prepends_to_x_forwarded_for_do_not_buy_a_fresh_budget()
    {
        using var api = Api(permits: 3);
        // The front end appends the real client on the right; everything to its left is the
        // caller's own and changes every time here, as a forger's would.
        for (var i = 0; i < 3; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await Get(api, $"198.51.100.{i}, 203.0.113.9")).StatusCode);
        }

        Assert.Equal(HttpStatusCode.TooManyRequests, (await Get(api, "198.51.100.99, 203.0.113.9")).StatusCode);
    }

    [Fact]
    public async Task An_address_written_with_a_port_is_the_same_client_whatever_the_port()
    {
        using var api = Api(permits: 3);
        // App Service writes the client as ip:port, and the source port changes per connection.
        for (var i = 0; i < 3; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await Get(api, $"203.0.113.9:{50000 + i}")).StatusCode);
        }

        Assert.Equal(HttpStatusCode.TooManyRequests, (await Get(api, "203.0.113.9:51234")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Get(api, "203.0.113.9")).StatusCode);
    }

    [Fact]
    public async Task Import_has_its_own_tighter_budget_and_other_requests_keep_working()
    {
        using var api = Api(permits: 20, imports: 2);
        Assert.Equal(HttpStatusCode.Created, (await Import(api, "203.0.113.5")).StatusCode);
        Assert.Equal(HttpStatusCode.Created, (await Import(api, "203.0.113.5")).StatusCode);

        Assert.Equal(HttpStatusCode.TooManyRequests, (await Import(api, "203.0.113.5")).StatusCode);
        Assert.Equal(2, api.Repository.All.Count);
        Assert.Equal(HttpStatusCode.OK, (await Get(api, "203.0.113.5")).StatusCode);
    }

    [Fact]
    public void The_shipped_budgets_are_120_requests_and_10_imports_a_minute()
    {
        using var api = TestApi.LocalDev();
        var options = api.Services.GetRequiredService<IOptions<RateLimitOptions>>().Value;

        Assert.Equal((120, 10), (options.PermitsPerMinute, options.ImportsPerMinute));
    }

    [Theory]
    [InlineData("RateLimiting:PermitsPerMinute")]
    [InlineData("RateLimiting:ImportsPerMinute")]
    public async Task A_budget_that_is_not_positive_fails_startup_validation(string key)
    {
        // Runs the same check the host runs when it starts (ValidateOnStart registers it with
        // IAsyncStartupValidator), without starting the whole app. Starting it through
        // WebApplicationFactory raced: when start-up failed, the factory disposed the host while
        // Program's own start-up code was still running, so the error that surfaced was
        // sometimes an ObjectDisposedException instead of the validation failure.
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { [key] = "0" })
            .Build();
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddRecipeVaultRateLimiting();
        await using var provider = services.BuildServiceProvider();

        var error = await Assert.ThrowsAsync<OptionsValidationException>(
            () => provider.GetRequiredService<IAsyncStartupValidator>()
                .ValidateAsync(CancellationToken.None));

        Assert.Equal(typeof(RateLimitOptions), error.OptionsType);
        Assert.Contains("RateLimiting budgets must be positive", error.Message, StringComparison.Ordinal);
    }
}
