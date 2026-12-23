using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using RecipeVault.Application.Sharing;
using Xunit;
using static RecipeVault.ApiTests.SharingApi;

namespace RecipeVault.ApiTests;

/// <summary><c>DELETE /api/shares</c>: turns off every link of the signed-in user, and nobody else's.</summary>
public sealed class StopAllSharingEndpointTests
{
    private const string Route = "/api/shares";

    [Fact]
    public async Task It_ends_every_link_keeps_the_recipes_and_can_be_repeated()
    {
        using var api = Api();
        api.Repository.Add(Private(Me, "r-2"));
        var tokens = new[] { await TurnOn(api), await TurnOn(api, "r-2") };

        for (var i = 0; i < 2; i++)
        {
            var response = await api.Client.DeleteAsync(Route);
            Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
            Assert.Empty(await response.Content.ReadAsStringAsync());
        }

        foreach (var token in tokens)
        {
            await AssertDead(await Open(api, token));
        }

        Assert.Empty(api.ShareStore.Shares);
        Assert.Empty(api.ShareStore.Lookups);
        Assert.Equal(2, api.Repository.All.Count);
    }

    [Theory]
    [InlineData("Sharing:ReportEmail", "")]
    [InlineData("Sharing:Enabled", "false")]
    public async Task It_works_while_sharing_is_switched_off(string setting, string value)
    {
        using var api = Api((setting, value));
        const string hash = "0123456789abcdef";
        await api.ShareStore.AddPendingLookupAsync(new ShareLookup(hash, Me, "r-1"), CancellationToken.None);
        await api.ShareStore.TrySaveAsync(new RecipeShare(Me, "r-1", hash, Private(Me).CreatedAt), null, CancellationToken.None);
        Assert.Equal(HttpStatusCode.Forbidden, (await api.Client.PostAsync("/api/recipes/r-1/share", null)).StatusCode);

        Assert.Equal(HttpStatusCode.NoContent, (await api.Client.DeleteAsync(Route)).StatusCode);

        Assert.Empty(api.ShareStore.Shares);
        Assert.Empty(api.ShareStore.Lookups);
    }

    [Fact]
    public async Task Without_a_sign_in_it_is_refused_and_reads_nothing()
    {
        using var api = TestApi.Create("Production");

        Assert.Equal(HttpStatusCode.Unauthorized, (await api.Client.DeleteAsync(Route)).StatusCode);
        Assert.Equal(0, api.ShareStore.Calls);
    }

    [Fact]
    public async Task Another_users_links_keep_working()
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntra(tenant, settings: [("Sharing:ReportEmail", ReportEmail)]);
        api.Repository.Add(Private("user-a"));
        api.Repository.Add(Private("user-b"));
        var linkOfA = await ShareAs(api, tenant, "user-a");
        var linkOfB = await ShareAs(api, tenant, "user-b");

        // Naming another user changes nothing: the user is the one the token names.
        Assert.Equal(
            HttpStatusCode.NoContent,
            (await SendAs(api, tenant, "user-b", HttpMethod.Delete, Route + "?userId=user-a")).StatusCode);

        await AssertDead(await Open(api, linkOfB));
        Assert.Equal(HttpStatusCode.OK, (await Open(api, linkOfA)).StatusCode);
        Assert.Equal("user-a", Assert.Single(api.ShareStore.Shares).UserId);
    }

    [Fact]
    public async Task It_shares_the_tight_budget_of_the_other_delete_that_can_write_a_lot()
    {
        using var api = Api(("RateLimiting:ImportsPerMinute", "2"));

        Assert.Equal(HttpStatusCode.NoContent, (await api.Client.DeleteAsync(Route)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await api.Client.DeleteAsync(Route)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await api.Client.DeleteAsync(Route)).StatusCode);

        // Turning off one link is not held up by it.
        Assert.Equal(HttpStatusCode.NoContent, (await api.Client.DeleteAsync("/api/recipes/r-1/share")).StatusCode);
    }

    private static async Task<string> ShareAs(TestApi api, FakeEntraTenant tenant, string oid)
    {
        var response = await SendAs(api, tenant, oid, HttpMethod.Post, "/api/recipes/r-1/share");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("token").GetString()!;
    }

    private static Task<HttpResponseMessage> SendAs(TestApi api, FakeEntraTenant tenant, string oid, HttpMethod method, string url)
    {
        var request = new HttpRequestMessage(method, url);
        request.Headers.Authorization = new AuthenticationHeaderValue(
            "Bearer", tenant.Token(new Dictionary<string, object> { ["oid"] = oid, ["name"] = "N" }));
        return api.Client.SendAsync(request);
    }
}
