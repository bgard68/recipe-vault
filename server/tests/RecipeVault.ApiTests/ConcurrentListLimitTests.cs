using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// GET /api/recipes: one user may have only a few lists running at once, whatever addresses they
/// come from; one more is the usual 429, and a list after another has finished is never refused.
/// </summary>
public sealed class ConcurrentListLimitTests
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    private static TestApi Api(FakeEntraTenant tenant, int lists) => TestApi.WithEntra(
        tenant,
        settings: [("RateLimiting:UserConcurrentLists", lists.ToString(System.Globalization.CultureInfo.InvariantCulture))]);

    private static Task<HttpResponseMessage> ListAs(TestApi api, string token, string url = "/api/recipes")
    {
        var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return api.Client.SendAsync(request);
    }

    private static string TokenFor(FakeEntraTenant tenant, string userId) =>
        tenant.Token(new Dictionary<string, object> { ["oid"] = userId, ["name"] = "Test User" });

    [Theory]
    [InlineData("/api/recipes")]
    [InlineData("/api/recipes?limit=5")]
    public async Task One_list_too_many_at_once_is_the_usual_429_until_another_finishes(string url)
    {
        using var tenant = new FakeEntraTenant();
        using var api = Api(tenant, lists: 2);
        var token = TokenFor(tenant, "user-1");
        using var running = new SemaphoreSlim(0);
        var finish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        api.Repository.BeforeList = userId =>
        {
            if (userId != "user-1")
            {
                return Task.CompletedTask;
            }

            running.Release();
            return finish.Task;
        };
        var first = ListAs(api, token);
        var second = ListAs(api, token);
        Assert.True(await running.WaitAsync(Patience));
        Assert.True(await running.WaitAsync(Patience));

        // Times out, rather than hanging, if the third is let in and waits with the others.
        var rejected = await ListAs(api, token, url).WaitAsync(Patience);

        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);
        Assert.Equal("1", Assert.Single(rejected.Headers.GetValues("Retry-After")));
        Assert.Equal("no-store", rejected.Headers.CacheControl?.ToString());
        var body = await rejected.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(RateLimitingSetup.TooManyRequestsMessage, body.GetProperty("error").GetString());

        // Another user is not affected, nor are this user's other requests.
        Assert.Equal(HttpStatusCode.OK, (await ListAs(api, TokenFor(tenant, "user-2"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await ListAs(api, token, "/api/recipes/missing")).StatusCode);

        finish.SetResult();
        Assert.Equal(HttpStatusCode.OK, (await first).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await second).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await ListAs(api, token)).StatusCode);
    }

    [Fact]
    public async Task Pages_loaded_one_after_another_never_reach_the_limit()
    {
        using var tenant = new FakeEntraTenant();
        using var api = Api(tenant, lists: 1);
        var token = TokenFor(tenant, "user-1");

        for (var page = 0; page < 20; page++)
        {
            Assert.Equal(HttpStatusCode.OK, (await ListAs(api, token, "/api/recipes?limit=100")).StatusCode);
        }
    }

    [Fact]
    public async Task An_anonymous_list_is_still_the_401()
    {
        using var tenant = new FakeEntraTenant();
        using var api = Api(tenant, lists: 1);

        Assert.Equal(HttpStatusCode.Unauthorized, (await api.Client.GetAsync("/api/recipes")).StatusCode);
    }

    [Fact]
    public void The_shipped_limit_is_four_lists_at_once()
    {
        using var api = TestApi.LocalDev();

        Assert.Equal(4, api.Services.GetRequiredService<IOptions<RateLimitOptions>>().Value.UserConcurrentLists);
    }

    [Fact]
    public async Task A_limit_that_is_not_positive_fails_startup_validation()
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["RateLimiting:UserConcurrentLists"] = "0" })
            .Build();
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddRecipeVaultRateLimiting();
        await using var provider = services.BuildServiceProvider();

        await Assert.ThrowsAsync<OptionsValidationException>(
            () => provider.GetRequiredService<IAsyncStartupValidator>().ValidateAsync(CancellationToken.None));
    }
}
