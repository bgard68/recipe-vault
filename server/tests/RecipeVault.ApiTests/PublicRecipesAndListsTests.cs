using System.Net;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using Xunit;
using static RecipeVault.ApiTests.PublishingApi;

namespace RecipeVault.ApiTests;

/// <summary>That only a new account's first list needs the public recipes.</summary>
public sealed class PublicRecipesAndListsTests
{
    /// <summary>Else trouble with the public recipes would keep everybody from their own.</summary>
    [Theory]
    [InlineData("/api/recipes")]
    [InlineData("/api/recipes?limit=50")]
    public async Task An_account_that_has_its_samples_never_waits_for_the_public_recipes(string url)
    {
        using var site = new PublishingApi();
        site.Api.Samples.Originals = [SampleOf("template", "seed-1", "Sample")];
        Assert.Equal(HttpStatusCode.OK, (await site.Get(url, Other)).StatusCode);

        // Publishing also drops what was in memory, so asking for the public recipes would have to read them.
        await site.Publish(ForNewAccounts);
        var reads = site.Api.PublicationStore.CallsOf(InMemoryPublicationStore.List);
        site.Api.PublicationStore.Before = _ => throw new RecipeStoreException(
            RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, new IOException("down"));

        var response = await site.Get(url, Other);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains("seed-1", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.Equal(reads, site.Api.PublicationStore.CallsOf(InMemoryPublicationStore.List));
    }
}
