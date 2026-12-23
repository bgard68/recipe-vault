using System.Net;
using Microsoft.Extensions.Options;
using RecipeVault.Application.Sharing;
using Xunit;
using static RecipeVault.ApiTests.SharingApi;

namespace RecipeVault.ApiTests;

/// <summary>What the settings do to sharing: the limits on opening links, the pause switch and the report address.</summary>
public sealed class SharingSettingsTests
{
    [Fact]
    public async Task Opening_links_has_a_limit_per_address()
    {
        using var api = Api(("RateLimiting:SharedPermitsPerMinute", "2"));

        Assert.Equal(HttpStatusCode.NotFound, (await Open(api, Unknown, "203.0.113.1")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Open(api, "short", "203.0.113.1")).StatusCode);
        var refused = await Open(api, Unknown, "203.0.113.1");
        Assert.Equal(HttpStatusCode.TooManyRequests, refused.StatusCode);
        Assert.NotEmpty(refused.Headers.GetValues("Retry-After"));
        Assert.Equal(HttpStatusCode.NotFound, (await Open(api, Unknown, "203.0.113.2")).StatusCode);
    }

    [Fact]
    public async Task Opening_links_has_one_limit_for_everyone_that_refused_requests_do_not_use_up()
    {
        using var api = Api(("RateLimiting:SharedPermitsPerMinute", "1"), ("RateLimiting:SharedPermitsPerMinuteInTotal", "3"));

        for (var i = 0; i < 5; i++)
        {
            await Open(api, Unknown, "203.0.113.1");
        }

        Assert.Equal(HttpStatusCode.NotFound, (await Open(api, Unknown, "203.0.113.2")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Open(api, Unknown, "203.0.113.3")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Open(api, Unknown, "203.0.113.4")).StatusCode);

        // The rest of the app has its own budgets.
        Assert.Equal(HttpStatusCode.OK, (await api.Client.GetAsync("/api/recipes")).StatusCode);
    }

    [Fact]
    public void The_limits_default_to_30_per_address_and_120_in_total()
    {
        using var api = TestApi.Create("Production");
        var options = (IOptions<WebApi.Hosting.RateLimitOptions>)api.Services.GetService(typeof(IOptions<WebApi.Hosting.RateLimitOptions>))!;

        Assert.Equal((30, 120), (options.Value.SharedPermitsPerMinute, options.Value.SharedPermitsPerMinuteInTotal));
    }

    [Theory]
    [InlineData("false", 0)]
    [InlineData("False", 0)]
    [InlineData("off", 1)]
    [InlineData("0", 1)]
    [InlineData("", 1)]
    public async Task With_sharing_off_links_are_dead_new_ones_are_refused_and_turning_off_still_works(string enabled, int warnings)
    {
        using var api = Api(("Sharing:Enabled", enabled));
        Assert.Equal(warnings, api.Logs.GetSnapshot().Count(r => r.Message == "Sharing:Enabled is neither true nor false, so sharing recipes is off."));
        var token = (await new RecipeSharingService(api.Repository, api.ShareStore).TurnOnAsync(Me, "r-1", CancellationToken.None)).Token!;

        await AssertDead(await Open(api, token));
        var refused = await api.Client.PostAsync("/api/recipes/r-1/share", null);
        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        Assert.Equal("{\"error\":\"Sharing is turned off for now.\"}", await refused.Content.ReadAsStringAsync());
        Assert.True(await IsShared(api));

        Assert.Equal(HttpStatusCode.NoContent, (await api.Client.DeleteAsync("/api/recipes/r-1/share")).StatusCode);
        Assert.False(await IsShared(api));
        Assert.Empty(api.ShareStore.Lookups);
    }

    [Theory]
    [InlineData("", false)]
    [InlineData(" ", true)]
    [InlineData("nobody", true)]
    [InlineData("a@b", true)]
    [InlineData("a@b.co\n", true)]
    [InlineData(" a@b.co", true)]
    [InlineData("a@b.co?bcc=x", true)]
    [InlineData("a@b.co?bcc=x@y.zz", true)]
    [InlineData("a@b.co,c@d.ee", true)]
    [InlineData("a%0Abcc@b.co", true)]
    [InlineData("javascript:alert(1)", true)]
    [InlineData("javascript:a@b.co", true)]
    [InlineData("<b>a@b.co</b>", true)]
    [InlineData("a@b..co", true)]
    [InlineData("\u0430@b.co", true)]
    public async Task Without_a_plain_report_address_sharing_is_off_and_the_api_runs(string address, bool warns)
    {
        using var api = Api(("Sharing:ReportEmail", address));
        var token = (await new RecipeSharingService(api.Repository, api.ShareStore).TurnOnAsync(Me, "r-1", CancellationToken.None)).Token!;

        Assert.Equal(HttpStatusCode.OK, (await api.Client.GetAsync("/api/health")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await api.Client.PostAsync("/api/recipes/r-1/share", null)).StatusCode);
        await AssertDead(await Open(api, token));

        var warnings = api.Logs.GetSnapshot().Where(r => r.Message.Contains("ReportEmail", StringComparison.Ordinal)).ToList();
        Assert.Equal(warns ? 1 : 0, warnings.Count);
        Assert.All(warnings, w => Assert.Equal(
            "Sharing:ReportEmail is set but is not a plain email address, so sharing recipes is off and signed-in users get no contact address.", w.Message));
    }

    [Fact]
    public void The_longest_address_is_254_characters_and_a_hostile_one_is_refused()
    {
        static bool IsOn(string address) => new WebApi.Hosting.SharingOptions { ReportEmail = address }.IsOn(out _);
        var domain = string.Join('.', Enumerable.Repeat(new string('a', 47), 4));

        Assert.True(IsOn(new string('a', 62) + "@" + domain));
        Assert.False(IsOn(new string('a', 63) + "@" + domain));
        Assert.False(IsOn(new string('a', 65) + "@b.co"));
        Assert.False(IsOn("a@" + string.Concat(Enumerable.Repeat("a.", 1_000_000)) + "!"));
    }
}
