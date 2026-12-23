using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Xunit;
using static RecipeVault.ApiTests.SharingApi;

namespace RecipeVault.ApiTests;

/// <summary><c>contactEmail</c> in <c>GET /api/auth/me</c>: where a signed-in user can write in private.</summary>
public sealed class ContactEmailTests
{
    private const string Route = "/api/auth/me";

    [Theory]
    [InlineData("true")]
    [InlineData("false")]
    [InlineData("off")]
    public async Task A_signed_in_user_gets_the_address_also_while_sharing_is_paused(string sharing)
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntra(tenant, settings: [("Sharing:ReportEmail", ReportEmail), ("Sharing:Enabled", sharing)]);
        using var request = new HttpRequestMessage(HttpMethod.Get, Route);
        request.Headers.Authorization = new AuthenticationHeaderValue(
            "Bearer", tenant.Token(new Dictionary<string, object> { ["oid"] = "user-a", ["name"] = "N" }));

        var response = await api.Client.SendAsync(request);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(ReportEmail, body.GetProperty("contactEmail").GetString());
        Assert.DoesNotContain(api.Logs.GetSnapshot(), r => r.Message.Contains(ReportEmail, StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("")]
    [InlineData("nobody")]
    [InlineData("a@example.com\n")]
    [InlineData("a@example.com?bcc=b@example.com")]
    [InlineData("a@example.com,b@example.com")]
    [InlineData("<b>a@example.com</b>")]
    public async Task Without_a_plain_address_there_is_none(string address)
    {
        using var api = Api(("Sharing:ReportEmail", address));

        var body = await api.Client.GetFromJsonAsync<JsonElement>(Route);

        Assert.Equal(Me, body.GetProperty("user").GetProperty("userId").GetString());
        Assert.False(body.TryGetProperty("contactEmail", out _));

        // The control: the same request does give a valid one.
        using var valid = Api();
        Assert.True((await valid.Client.GetFromJsonAsync<JsonElement>(Route)).TryGetProperty("contactEmail", out _));
    }

    /// <summary>A mistake in the block list pauses sharing, which is no reason to leave users without an address.</summary>
    [Fact]
    public async Task It_is_there_while_an_invalid_block_list_pauses_sharing()
    {
        using var api = Api(("Sharing:BlockedLinks", "not-a-hash"));

        Assert.Equal(HttpStatusCode.Forbidden, (await api.Client.PostAsync("/api/recipes/r-1/share", null)).StatusCode);
        Assert.Equal(ReportEmail, (await api.Client.GetFromJsonAsync<JsonElement>(Route)).GetProperty("contactEmail").GetString());
    }

    [Fact]
    public async Task The_answer_counts_towards_the_daily_bytes_and_is_not_stored()
    {
        using var api = DailyByteApi.Create();
        var before = DailyByteApi.Used(api);

        var response = await api.Client.GetAsync(Route);
        var body = await response.Content.ReadAsStringAsync();

        Assert.Contains(ReportEmail, body, StringComparison.Ordinal);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        Assert.Equal(before + body.Length + 400, DailyByteApi.Used(api));
    }

    [Fact]
    public async Task Nobody_gets_it_without_a_sign_in()
    {
        using var api = TestApi.Create("Production", [("Sharing:ReportEmail", ReportEmail)]);

        Assert.Equal(HttpStatusCode.Unauthorized, (await api.Client.GetAsync(Route)).StatusCode);
        foreach (var url in new[] { Route, "/api/health", "/api/auth/status", "/api/recipes" })
        {
            Assert.DoesNotContain(ReportEmail, await (await api.Client.GetAsync(url)).Content.ReadAsStringAsync(), StringComparison.Ordinal);
        }

        Assert.DoesNotContain(ReportEmail, await (await Open(api, Unknown)).Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }
}
