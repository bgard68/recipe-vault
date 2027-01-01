using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// How much the public recipes may cost: the shipped limits, which keep strangers from using up what the
/// users need, and where the whole app's budget stops them.
/// </summary>
public sealed class PublicRecipeLimitTests
{
    private static void AssertAgreed(DailyByteOptions o)
    {
        Assert.Equal((4, 6), (o.PublicRefuseMegabytes, o.PublicCutMegabytes));
        Assert.Equal(
            (16, 20, 25), (o.PublicInTotalRefusePhotosMegabytes, o.PublicInTotalRefuseMegabytes, o.PublicInTotalCutMegabytes));
        Assert.Equal(80, o.AppRefusePhotosMegabytes);
    }

    private static void AssertAgreed(RateLimitOptions o) =>
        Assert.Equal((60, 600), (o.PublicPermitsPerMinute, o.PublicPermitsPerMinuteInTotal));

    /// <summary>In appsettings.json, which counts, and in the code, which counts if a line is lost there.</summary>
    [Fact]
    public void The_shipped_limits_are_the_agreed_ones()
    {
        // As in production, so that no developer's own settings are read.
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntra(tenant);

        AssertAgreed(api.Services.GetRequiredService<IOptions<DailyByteOptions>>().Value);
        AssertAgreed(api.Services.GetRequiredService<IOptions<RateLimitOptions>>().Value);
        AssertAgreed(new DailyByteOptions());
        AssertAgreed(new RateLimitOptions());
    }

    [Fact]
    public async Task When_the_whole_app_has_sent_much_the_public_pictures_stop_first_and_then_the_list()
    {
        using var api = await PublicRecipeEndpointTests.WithBudgets(_ => { });
        var budget = api.Services.GetRequiredService<DailyByteBudget>();
        var photo = "/api/public/photos/" + TestJpeg.Photo(1).Hash;
        budget.TryCount(null, 79_000_000);
        Assert.Equal(HttpStatusCode.OK, (await PublicRecipeEndpointTests.From(api, "203.0.113.1", photo)).StatusCode);

        budget.TryCount(null, 1_000_000);

        await DailyByteApi.AssertRefused(
            await PublicRecipeEndpointTests.From(api, "203.0.113.1", photo), DailyByteBudgetSetup.PublicMessage);
        Assert.Equal(HttpStatusCode.OK, (await PublicRecipeEndpointTests.From(api, "203.0.113.1", PublishingApi.PublicList)).StatusCode);

        budget.TryCount(null, 30_000_000);

        await DailyByteApi.AssertRefused(
            await PublicRecipeEndpointTests.From(api, "203.0.113.1", PublishingApi.PublicList), DailyByteBudgetSetup.PublicMessage);
        await DailyByteApi.AssertNeverRefusedStillWork(api);
    }
}
