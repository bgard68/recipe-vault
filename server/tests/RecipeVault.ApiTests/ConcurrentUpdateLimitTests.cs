using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// PUT /api/recipes/{id}, /api/meal-plan and /api/shopping-list together: one user may have only so
/// many updates running at once, whatever addresses they come from; one more is the usual 429, and an
/// update that has ended, saved or not, never counts against the next.
/// </summary>
public sealed class ConcurrentUpdateLimitTests
{
    private const string ValidBody = """{"title":"Edited"}""";

    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    /// <summary>The API with that cap, and recipes r-1 to r-3 for user-1 and r-3 for user-2.</summary>
    private static TestApi Api(FakeEntraTenant tenant, int updates)
    {
        var api = TestApi.WithEntra(
            tenant,
            settings: [("RateLimiting:UserConcurrentUpdates", updates.ToString(CultureInfo.InvariantCulture))]);
        foreach (var (user, id) in new[] { ("user-1", "r-1"), ("user-1", "r-2"), ("user-1", "r-3"), ("user-2", "r-3") })
        {
            api.Repository.Add(InMemoryRecipeRepository.Sample(user, id));
        }

        return api;
    }

    private static string TokenFor(FakeEntraTenant tenant, string userId) =>
        tenant.Token(new Dictionary<string, object> { ["oid"] = userId, ["name"] = "Test User" });

    private static Task<HttpResponseMessage> SendAs(
        TestApi api, string token, HttpMethod method, string url, string? json = null, string? ifMatch = null)
    {
        var request = new HttpRequestMessage(method, url)
        {
            Content = json is null ? null : new StringContent(json, Encoding.UTF8, "application/json"),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        if (ifMatch is not null)
        {
            Assert.True(request.Headers.TryAddWithoutValidation("If-Match", ifMatch));
        }

        return api.Client.SendAsync(request);
    }

    private static Task<HttpResponseMessage> PutAs(TestApi api, string token, string id, string json = ValidBody) =>
        SendAs(api, token, HttpMethod.Put, $"/api/recipes/{id}", json);

    [Fact]
    public async Task One_update_too_many_at_once_is_the_usual_429_until_another_finishes()
    {
        using var tenant = new FakeEntraTenant();
        using var api = Api(tenant, updates: 2);
        var token = TokenFor(tenant, "user-1");
        using var running = new SemaphoreSlim(0);
        var finish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        api.Repository.BeforeGetForUpdate = (_, id) =>
        {
            if (id == "r-3")
            {
                return Task.CompletedTask;
            }

            running.Release();
            return finish.Task;
        };
        var first = PutAs(api, token, "r-1");
        var second = PutAs(api, token, "r-2");
        Assert.True(await running.WaitAsync(Patience));
        Assert.True(await running.WaitAsync(Patience));

        var rejected = await PutAs(api, token, "r-3");

        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);
        Assert.Equal("1", Assert.Single(rejected.Headers.GetValues("Retry-After")));
        Assert.Equal("no-store", rejected.Headers.CacheControl?.ToString());
        var body = await rejected.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(RateLimitingSetup.TooManyRequestsMessage, body.GetProperty("error").GetString());
        Assert.Equal(0, api.Repository.ReplaceCount);

        // Another user is not affected, nor are this user's other requests (lists have their own cap).
        Assert.Equal(HttpStatusCode.OK, (await PutAs(api, TokenFor(tenant, "user-2"), "r-3")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SendAs(api, token, HttpMethod.Get, "/api/recipes/r-3")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SendAs(api, token, HttpMethod.Get, "/api/recipes")).StatusCode);

        finish.SetResult();
        Assert.Equal(HttpStatusCode.OK, (await first).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await second).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await PutAs(api, token, "r-3")).StatusCode);
    }

    /// <summary>The meal plan and the shopping list are saved under the same cap as a recipe's update, not one of their own.</summary>
    [Theory]
    [InlineData("/api/meal-plan", """{"entries":[]}""")]
    [InlineData("/api/shopping-list", """{"items":[]}""")]
    public async Task Saving_a_kitchen_document_counts_against_the_same_cap(string url, string json)
    {
        using var tenant = new FakeEntraTenant();
        using var api = Api(tenant, updates: 1);
        var token = TokenFor(tenant, "user-1");
        using var running = new SemaphoreSlim(0);
        var finish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        api.Repository.BeforeGetForUpdate = (_, _) =>
        {
            running.Release();
            return finish.Task;
        };
        var held = PutAs(api, token, "r-1");
        Assert.True(await running.WaitAsync(Patience));

        var rejected = await SendAs(api, token, HttpMethod.Put, url, json, "\"none\"");

        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);
        Assert.Empty(api.Documents.Keys);

        finish.SetResult();
        Assert.Equal(HttpStatusCode.OK, (await held).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SendAs(api, token, HttpMethod.Put, url, json, "\"none\"")).StatusCode);
    }

    /// <summary>With a cap of one, an update that kept its place would turn every later one into a 429.</summary>
    [Fact]
    public async Task An_update_gives_its_place_back_however_it_ends()
    {
        using var tenant = new FakeEntraTenant();
        using var api = Api(tenant, updates: 1);
        var token = TokenFor(tenant, "user-1");
        var tooLarge = JsonSerializer.Serialize(new { title = "T", notes = new string('n', 1024 * 1024) });

        Assert.Equal(HttpStatusCode.OK, (await PutAs(api, token, "r-1")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await PutAs(api, token, "r-1", "{ nope")).StatusCode);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await PutAs(api, token, "r-1", tooLarge)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await PutAs(api, token, "missing")).StatusCode);

        api.Repository.FailWith = new InvalidOperationException("the store broke");
        Assert.Equal(HttpStatusCode.InternalServerError, (await PutAs(api, token, "r-1")).StatusCode);
        api.Repository.FailWith = null;

        Assert.Equal(HttpStatusCode.OK, (await PutAs(api, token, "r-1")).StatusCode);
    }

    [Fact]
    public async Task An_anonymous_update_is_still_the_401()
    {
        using var tenant = new FakeEntraTenant();
        using var api = Api(tenant, updates: 1);

        var response = await api.Client.PutAsync(
            "/api/recipes/r-1", new StringContent(ValidBody, Encoding.UTF8, "application/json"));

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public void The_shipped_limit_is_sixteen_updates_at_once()
    {
        using var api = TestApi.LocalDev();

        Assert.Equal(16, api.Services.GetRequiredService<IOptions<RateLimitOptions>>().Value.UserConcurrentUpdates);
    }

    [Fact]
    public async Task A_limit_that_is_not_positive_fails_startup_validation()
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["RateLimiting:UserConcurrentUpdates"] = "0" })
            .Build();
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddRecipeVaultRateLimiting();
        await using var provider = services.BuildServiceProvider();

        await Assert.ThrowsAsync<OptionsValidationException>(
            () => provider.GetRequiredService<IAsyncStartupValidator>().ValidateAsync(CancellationToken.None));
    }
}
