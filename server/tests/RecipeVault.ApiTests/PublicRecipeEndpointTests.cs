using System.Net;
using System.Text;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using RecipeVault.WebApi.Endpoints;
using RecipeVault.WebApi.Hosting;
using Xunit;
using static RecipeVault.ApiTests.PublishingApi;

namespace RecipeVault.ApiTests;

/// <summary>
/// What anyone can read without a sign-in: nothing the owner did not choose, only while it is public, and
/// only as much of it as the daily and per-minute budgets allow.
/// </summary>
public sealed class PublicRecipeEndpointTests
{
    private const string PublicPhotos = "/api/public/photos/";

    [Fact]
    public async Task Nothing_private_is_in_the_answer()
    {
        using var site = new PublishingApi();
        site.Api.Repository.Add(new Recipe(
            Id: "SECRET-RECIPE-ID",
            UserId: Owner,
            Title: "Soup",
            Description: "Hot.",
            Category: "Dinner",
            Difficulty: "Easy",
            PrepTime: 1,
            CookTime: 2,
            Servings: 3,
            Rating: 5,
            Favorite: true,
            Tags: ["warm"],
            Ingredients: [new Ingredient("SECRET-INGREDIENT-ID", "1", "l", "milk")],
            Steps: ["Heat."],
            Notes: "SECRET-NOTES",
            ImageUrl: "https://example.com/SECRET-IMAGE",
            SourceUrl: "https://example.com/soup",
            CreatedAt: "1999-01-01T00:00:00.000Z",
            UpdatedAt: "1999-02-02T00:00:00.000Z"));
        var hash = await site.SavePhoto(1, "SECRET-RECIPE-ID");
        await site.Publish(recipeId: "SECRET-RECIPE-ID");

        var response = await site.Get(PublicList);
        var raw = response.Headers + (await response.Content.ReadAsStringAsync());

        foreach (var hidden in new[] { "SECRET", "1999-", hash, "rating", "favorite", "imageUrl", "createdAt", "updatedAt", "publishedAt", "userId", "ownerId", "recipeId" })
        {
            Assert.DoesNotContain(hidden, raw, StringComparison.OrdinalIgnoreCase);
        }

        var recipe = Assert.Single(await site.PublicRecipes());
        Assert.Equal(
            ["id", "inDemo", "title", "description", "category", "difficulty", "prepTime", "cookTime", "servings", "tags", "ingredients", "steps", "notes", "sourceUrl"],
            Names(recipe));
        Assert.Equal(["id", "amount", "unit", "item"], Names(recipe.GetProperty("ingredients")[0]));
        Assert.Equal(("1", ""), (recipe.GetProperty("ingredients")[0].GetProperty("id").GetString(), recipe.GetProperty("notes").GetString()));
        Assert.Equal(HttpStatusCode.NotFound, (await site.Get(PublicPhotos + hash)).StatusCode);

        // The owner's own answers do not repeat it either, and no log line has it.
        Assert.DoesNotContain(Owner, await (await site.Get("/api/publications", Owner)).Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.DoesNotContain(site.Api.Logs.GetSnapshot(), r => r.Message.Contains(Owner, StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("JavaScript:alert(1)//https://example.com")]
    [InlineData("data:text/html,<script>alert(1)</script>")]
    public async Task A_source_that_is_no_web_link_never_comes_out(string link)
    {
        using var site = new PublishingApi();
        site.Api.Repository.Add(SampleOf(Owner, "r-1", "Toast") with { SourceUrl = link });
        await site.Publish();

        Assert.False(Assert.Single(await site.PublicRecipes()).TryGetProperty("sourceUrl", out _));
    }

    [Fact]
    public async Task What_was_chosen_is_there_also_for_a_recipe_that_is_not_in_the_demo()
    {
        using var site = new PublishingApi();
        site.Api.Repository.Add(SampleOf(Owner, "r-1", "Toast") with { Notes = "With butter" });
        site.Api.Repository.Add(SampleOf(Owner, "r-2", "Tea"));
        var hash = await site.SavePhoto(1);
        await site.Publish(ForNewAccounts, "r-2");
        await site.Publish($$"""{"inDemo":true,"forNewAccounts":false,"notes":"With butter","photo":"{{hash}}"}""");

        // One that is only for new accounts is listed too: their copies need its picture.
        var recipes = (await site.PublicRecipes()).ToDictionary(r => r.GetProperty("title").GetString()!);
        Assert.False(recipes["Tea"].GetProperty("inDemo").GetBoolean());
        Assert.Equal(("With butter", hash), (recipes["Toast"].GetProperty("notes").GetString(), recipes["Toast"].GetProperty("photo").GetString()));
    }

    [Fact]
    public async Task The_list_may_be_kept_but_is_asked_about_every_time()
    {
        using var site = new PublishingApi();
        await site.Publish();
        var first = await site.Get(PublicList);
        Assert.Equal("no-cache", first.Headers.CacheControl?.ToString());
        var tag = first.Headers.ETag!.ToString();

        Task<HttpResponseMessage> AgainAsync() => site.Send(HttpMethod.Get, PublicList, headers: h => h.Add("If-None-Match", tag));
        var same = await AgainAsync();
        Assert.Equal((HttpStatusCode.NotModified, tag, "no-cache"), (same.StatusCode, same.Headers.ETag?.ToString(), same.Headers.CacheControl?.ToString()));
        Assert.Empty(await same.Content.ReadAsByteArrayAsync());

        await site.Send(HttpMethod.Delete, RouteOf(), Owner);
        Assert.Equal(HttpStatusCode.OK, (await AgainAsync()).StatusCode);
    }

    [Fact]
    public async Task A_public_picture_can_be_kept_for_a_day_and_is_404_once_it_is_not_public()
    {
        using var site = new PublishingApi();
        var hash = await site.SavePhoto(1);
        await site.Publish(WithPhoto(hash));

        var photo = await site.Get(PublicPhotos + hash);
        Assert.Equal((HttpStatusCode.OK, "image/jpeg"), (photo.StatusCode, photo.Content.Headers.ContentType?.ToString()));
        Assert.Equal(("public, max-age=86400", $"\"{hash}\""), (photo.Headers.CacheControl?.ToString(), photo.Headers.ETag?.ToString()));
        Assert.Equal(TestJpeg.Photo(1).Bytes.ToArray(), await photo.Content.ReadAsByteArrayAsync());
        var same = await site.Send(HttpMethod.Get, PublicPhotos + hash, headers: h => h.Add("If-None-Match", $"\"{hash}\""));
        Assert.Equal((HttpStatusCode.NotModified, "public, max-age=86400"), (same.StatusCode, same.Headers.CacheControl?.ToString()));

        await site.Publish(DemoOnly);

        await AssertError(await site.Get(PublicPhotos + hash), HttpStatusCode.NotFound, PublicRecipeEndpoints.PhotoNotFoundMessage);
    }

    [Theory]
    [InlineData("0123456789abcdef")]
    [InlineData("0123456789ABCDEF")]
    [InlineData("short")]
    [InlineData("..%2F..%2Fsecret")]
    public async Task A_picture_that_is_not_public_is_404_and_never_read(string hash)
    {
        using var site = new PublishingApi();

        await AssertError(await site.Get(PublicPhotos + hash), HttpStatusCode.NotFound, PublicRecipeEndpoints.PhotoNotFoundMessage);

        Assert.Equal(0, site.Api.PublicationStore.CallsOf(InMemoryPublicationStore.Photo));
    }

    [Fact]
    public async Task A_failure_is_a_503_that_nobody_keeps()
    {
        using var site = new PublishingApi();
        site.Api.PublicationStore.Before = _ => throw new RecipeStoreException(
            RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, new IOException("down"));

        foreach (var url in new[] { PublicList, PublicPhotos + "0123456789abcdef" })
        {
            var response = await site.Get(url);
            Assert.Equal((HttpStatusCode.ServiceUnavailable, "no-store"), (response.StatusCode, response.Headers.CacheControl?.ToString()));
        }
    }

    [Theory]
    [InlineData("RateLimiting:PublicPermitsPerMinute", HttpStatusCode.OK)]
    [InlineData("RateLimiting:PublicPermitsPerMinuteInTotal", HttpStatusCode.TooManyRequests)]
    public async Task Too_many_requests_a_minute_are_429(string setting, HttpStatusCode forAnotherAddress)
    {
        using var site = new PublishingApi(Owner, (setting, "2"));
        Task<HttpResponseMessage> FromAsync(string address, string url) => site.Send(HttpMethod.Get, url, headers: h => h.Add("X-Forwarded-For", address));
        await FromAsync("203.0.113.1", PublicList);
        await FromAsync("203.0.113.1", PublicPhotos + "0123456789abcdef");

        await AssertError(await FromAsync("203.0.113.1", PublicList), HttpStatusCode.TooManyRequests, RateLimitingSetup.TooManyRequestsMessage);
        Assert.Equal(forAnotherAddress, (await FromAsync("203.0.113.2", PublicList)).StatusCode);
    }

    private static readonly string BigHash = TestJpeg.Photo(1).Hash;

    /// <summary>The daily budgets on, and a public list of a little over a megabyte with one picture.</summary>
    internal static async Task<TestApi> WithBudgets(Action<DailyByteOptions> limits)
    {
        var api = TestApi.LocalDevWith(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(new MovableClock(DailyByteApi.LateEvening));
            services.Configure<PublishingOptions>(o => o.OwnerUserId = DailyByteApi.Me);
            services.Configure<DailyByteOptions>(o =>
            {
                o.Enabled = true;
                limits(o);
            });
        });
        var recipe = SampleOf(DailyByteApi.Me, "r-1", "Big") with { Steps = [new string('s', 1_100_000)], Photo = BigHash };
        var photo = TestJpeg.Photo(1);
        Assert.True(await api.PublicationStore.TrySaveAsync(
            new Publication(DailyByteApi.Me, "r-1", PublicRecipe.NewId(), true, false, false, "2026-01-02T03:04:05.000Z",
                PublicRecipeContent.From(recipe, includeNotes: false, includePhoto: true)),
            replaces: null,
            new PublicPhoto(photo.Hash, photo.Bytes),
            CancellationToken.None));
        return api;
    }

    internal static Task<HttpResponseMessage> From(TestApi api, string address, string url)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Add("X-Forwarded-For", address);
        return api.Client.SendAsync(request);
    }

    [Fact]
    public async Task Past_an_address_s_day_both_are_429_for_that_address_only()
    {
        using var api = await WithBudgets(o => (o.PublicRefuseMegabytes, o.PublicCutMegabytes) = (1, 2));
        Assert.Equal(HttpStatusCode.OK, (await From(api, "203.0.113.1", PublicList)).StatusCode);

        await DailyByteApi.AssertRefused(await From(api, "203.0.113.1", PublicList), DailyByteBudgetSetup.PublicMessage);
        await DailyByteApi.AssertRefused(await From(api, "203.0.113.1", PublicPhotos + BigHash), DailyByteBudgetSetup.PublicMessage);

        Assert.Equal(HttpStatusCode.OK, (await From(api, "203.0.113.2", PublicList)).StatusCode);
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        await DailyByteApi.AssertNeverRefusedStillWork(api);
    }

    [Fact]
    public async Task Past_everyone_s_day_the_pictures_are_refused_before_the_list()
    {
        using var api = await WithBudgets(o =>
            (o.PublicInTotalRefusePhotosMegabytes, o.PublicInTotalRefuseMegabytes, o.PublicInTotalCutMegabytes) = (1, 2, 4));
        Assert.Equal(HttpStatusCode.OK, (await From(api, "203.0.113.1", PublicPhotos + BigHash)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await From(api, "203.0.113.1", PublicList)).StatusCode);

        await DailyByteApi.AssertRefused(await From(api, "203.0.113.2", PublicPhotos + BigHash), DailyByteBudgetSetup.PublicMessage);
        Assert.Equal(HttpStatusCode.OK, (await From(api, "203.0.113.2", PublicList)).StatusCode);
        await DailyByteApi.AssertRefused(await From(api, "203.0.113.3", PublicList), DailyByteBudgetSetup.PublicMessage);
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
    }
}
