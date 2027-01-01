using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Application.Publishing;
using RecipeVault.Domain.Recipes;
using RecipeVault.WebApi.Endpoints;
using Xunit;
using static RecipeVault.ApiTests.PublishingApi;

namespace RecipeVault.ApiTests;

/// <summary>
/// What the site's owner does over HTTP to make recipes public: who may, what is refused, and that every
/// way a recipe or its picture goes takes the public copy with it.
/// </summary>
public sealed class PublicationEndpointTests
{
    private const string Forbidden = "You do not have access to this resource.";

    public static TheoryData<string, string> OwnerEndpoints => new()
    {
        { "GET", "/api/publications" },
        { "PUT", RouteOf() },
        { "DELETE", RouteOf() },
    };

    private static Task<HttpResponseMessage> Call(PublishingApi site, string method, string url, string? user) =>
        site.Send(new HttpMethod(method), url, user, method == "PUT" ? new StringContent(DemoOnly, Encoding.UTF8, "application/json") : null);

    [Theory]
    [MemberData(nameof(OwnerEndpoints))]
    public async Task Only_the_owner_is_let_in(string method, string url)
    {
        using var site = new PublishingApi();
        site.Api.Repository.Add(SampleOf(Other, "r-1", "Theirs"));

        await AssertError(await Call(site, method, url, user: null), HttpStatusCode.Unauthorized, "Authentication required.");
        await AssertError(await Call(site, method, url, Other), HttpStatusCode.Forbidden, Forbidden);
        await AssertError(await Call(site, method, url, Owner.ToLowerInvariant()), HttpStatusCode.Forbidden, Forbidden);
        Assert.Empty(site.Api.PublicationStore.All);

        Assert.True((await Call(site, method, url, Owner)).IsSuccessStatusCode);
    }

    /// <summary>An anonymous caller's user id is empty, which a blank setting must not match.</summary>
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public async Task With_a_blank_setting_nobody_is_let_in(string? setting)
    {
        using var site = new PublishingApi(setting);
        foreach (var endpoint in OwnerEndpoints)
        {
            var (method, url) = ((string)endpoint[0], (string)endpoint[1]);
            await AssertError(await Call(site, method, url, user: null), HttpStatusCode.Unauthorized, "Authentication required.");
            await AssertError(await Call(site, method, url, Owner), HttpStatusCode.Forbidden, Forbidden);
        }

        Assert.Empty(site.Api.PublicationStore.All);
        Assert.Empty(await site.PublicRecipes());
        Assert.False((await (await site.Get("/api/auth/me", Owner)).Content.ReadFromJsonAsync<JsonElement>()).TryGetProperty("canPublish", out _));
    }

    [Fact]
    public async Task Only_the_owner_is_told_that_they_can_publish()
    {
        using var site = new PublishingApi();

        Assert.True((await (await site.Get("/api/auth/me", Owner)).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("canPublish").GetBoolean());
        Assert.DoesNotContain("canPublish", await (await site.Get("/api/auth/me", Other)).Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    /// <summary>The user id names a partition, and this one holds the public recipes.</summary>
    [Theory]
    [InlineData("public:recipes")]
    [InlineData("PUBLIC:x")]
    public async Task The_public_partition_is_no_user(string userId)
    {
        using var site = new PublishingApi(owner: userId);

        Assert.Equal(HttpStatusCode.Unauthorized, (await site.Get("/api/recipes", userId)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await site.Get("/api/publications", userId)).StatusCode);
    }

    /// <summary>The same as the test below, which is set aside, with the limit as it is now.</summary>
    [Fact]
    public async Task What_publishing_answers_is_also_what_the_list_shows()
    {
        using var site = new PublishingApi();

        var published = await site.Publish();

        Assert.Equal(
            ["recipeId", "publicId", "title", "inDemo", "forNewAccounts", "includesNotes", "photo", "publishedAt", "changed", "notesChanged", "photoChanged"],
            Names(published));
        Assert.Equal(JsonValueKind.Null, published.GetProperty("photo").ValueKind);
        var list = await (await site.Get("/api/publications", Owner)).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(50, list.GetProperty("limit").GetInt32());
        Assert.Equal(published.GetRawText(), Assert.Single(list.GetProperty("publications").EnumerateArray()).GetRawText());
    }

    [Fact(Skip = "Set aside by the owner on 2027-01-01 until the move to PostgreSQL is done: the limit is 50 now, not 20.")]
    public async Task Publishing_answers_with_the_publication_and_the_list_shows_the_same()
    {
        using var site = new PublishingApi();

        var published = await site.Publish();

        Assert.Equal(
            ["recipeId", "publicId", "title", "inDemo", "forNewAccounts", "includesNotes", "photo", "publishedAt", "changed", "notesChanged", "photoChanged"],
            Names(published));
        Assert.Equal(JsonValueKind.Null, published.GetProperty("photo").ValueKind);
        var list = await (await site.Get("/api/publications", Owner)).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(20, list.GetProperty("limit").GetInt32());
        Assert.Equal(published.GetRawText(), Assert.Single(list.GetProperty("publications").EnumerateArray()).GetRawText());
    }

    [Theory]
    [InlineData("")]
    [InlineData("null")]
    [InlineData("[]")]
    [InlineData("{}")]
    [InlineData("""{"forNewAccounts":true,"notes":null,"photo":null}""")]
    [InlineData("""{"inDemo":true,"notes":null,"photo":null}""")]
    [InlineData("""{"inDemo":true,"forNewAccounts":true,"photo":null}""")]
    [InlineData("""{"inDemo":true,"forNewAccounts":true,"notes":null}""")]
    [InlineData("""{"inDemo":"true","forNewAccounts":true,"notes":null,"photo":null}""")]
    [InlineData("""{"inDemo":true,"forNewAccounts":1,"notes":null,"photo":null}""")]
    [InlineData("""{"inDemo":true,"forNewAccounts":true,"notes":true,"photo":null}""")]
    [InlineData("""{"inDemo":true,"forNewAccounts":true,"includeNotes":false,"photo":null}""")]
    [InlineData("""{"inDemo":true,"forNewAccounts":true,"notes":null,"photo":false}""")]
    [InlineData("""{"inDemo":true,"forNewAccounts":true,"notes":null,"photo":"0123456789abcdef0"}""")]
    [InlineData("""{"inDemo":false,"forNewAccounts":false,"notes":null,"photo":null}""")]
    public async Task A_body_that_does_not_say_everything_is_400(string body)
    {
        using var site = new PublishingApi();

        Assert.Equal(HttpStatusCode.BadRequest, (await site.Put(body)).StatusCode);

        Assert.Empty(site.Api.PublicationStore.All);
    }

    /// <summary>The longest notes a recipe can have reach the comparison however they are written; anything longer does not.</summary>
    [Theory]
    [InlineData(0, HttpStatusCode.Conflict)]
    [InlineData(1, HttpStatusCode.BadRequest)]
    public async Task Notes_are_taken_up_to_their_longest(int over, HttpStatusCode expected)
    {
        using var site = new PublishingApi();
        var notes = string.Concat(Enumerable.Repeat("\\u0001", RecipeRules.MaxNotesLength + over));

        var response = await site.Put($$"""{"inDemo":true,"forNewAccounts":false,"notes":"{{notes}}","photo":null}""");

        await AssertError(
            response, expected, over == 0 ? PublicationService.NotesChangedMessage : PublicationEndpoints.InvalidChoicesMessage);
        Assert.Empty(site.Api.PublicationStore.All);
    }

    [Fact]
    public async Task Refusals_have_their_own_status()
    {
        using var site = new PublishingApi();
        site.Api.Repository.Add(SampleOf(Other, "theirs", "Theirs"));

        await AssertError(await site.Put(DemoOnly, recipeId: "missing"), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertError(await site.Put(DemoOnly, recipeId: "theirs"), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertError(await site.Put(WithPhoto("0123456789abcdef")), HttpStatusCode.Conflict, PublicationService.PhotoChangedMessage);
        await AssertError(
            await site.Put("""{"inDemo":true,"forNewAccounts":false,"notes":"Not these","photo":null}"""),
            HttpStatusCode.Conflict,
            PublicationService.NotesChangedMessage);
        site.Api.Repository.Add(SampleOf(Owner, "r-1", new string('t', 40_000)));
        await AssertError(await site.Put(DemoOnly), HttpStatusCode.UnprocessableEntity, PublicationService.TooLargeMessage);

        var plain = await site.Send(HttpMethod.Put, RouteOf(), Owner, new StringContent(DemoOnly, Encoding.UTF8, "text/plain"));
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, plain.StatusCode);
        Assert.Empty(site.Api.PublicationStore.All);
    }

    [Fact]
    public async Task Taking_a_recipe_back_is_204_every_time()
    {
        using var site = new PublishingApi();
        await site.Publish();
        Assert.Single(await site.PublicRecipes());

        Assert.Equal(HttpStatusCode.NoContent, (await site.Send(HttpMethod.Delete, RouteOf(), Owner)).StatusCode);
        Assert.Empty(await site.PublicRecipes());
        Assert.Equal(HttpStatusCode.NoContent, (await site.Send(HttpMethod.Delete, RouteOf(), Owner)).StatusCode);
    }

    /// <summary>The endpoints have to use the service that knows of public copies, each of them.</summary>
    [Theory]
    [InlineData("DELETE", "/api/recipes/seed-1", 0)]
    [InlineData("DELETE", "/api/me/data", 0)]
    [InlineData("DELETE", "/api/recipes/seed-1/photo", 1)]
    [InlineData("POST", "/api/recipes/samples/restore", 1)]
    public async Task What_removes_the_recipe_or_its_picture_removes_the_public_one(string method, string url, int recipesLeft)
    {
        using var site = new PublishingApi();
        site.Api.Samples.Originals = [SampleOf("template", "seed-1", "Sample")];
        await site.Get("/api/recipes", Owner);
        var hash = await site.SavePhoto(1, "seed-1");
        await site.Publish(WithPhoto(hash), "seed-1");
        Assert.Equal(HttpStatusCode.OK, (await site.Get("/api/public/photos/" + hash)).StatusCode);

        var response = await site.Send(
            new HttpMethod(method),
            url,
            Owner,
            method == "POST" ? new StringContent("""{"mode":"reset"}""", Encoding.UTF8, "application/json") : null,
            headers => headers.Add(AccountEndpoints.ConfirmHeader, AccountEndpoints.ConfirmValue));

        Assert.True(response.IsSuccessStatusCode);
        Assert.Equal(recipesLeft, (await site.PublicRecipes()).Count);
        Assert.Equal(HttpStatusCode.NotFound, (await site.Get("/api/public/photos/" + hash)).StatusCode);
    }

    [Theory]
    [InlineData("/api/recipes")]
    [InlineData("/api/recipes?limit=50")]
    public async Task A_new_account_is_given_the_public_recipe_and_waits_while_it_cannot_be_read(string url)
    {
        using var site = new PublishingApi();
        site.Api.Samples.Originals = [SampleOf("template", "seed-1", "Sample")];
        var publicId = (await site.Publish(ForNewAccounts)).GetProperty("publicId").GetString();
        site.Api.PublicationStore.Before = _ => throw new Application.Recipes.RecipeStoreException(
            Application.Recipes.RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, new IOException("down"));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await site.Get(url, Other)).StatusCode);

        // The owner's change drops the failed load, so nobody has to wait for the ten seconds.
        site.Api.PublicationStore.Before = null;
        await site.Publish(ForNewAccounts);

        var recipes = (await (await site.Get(url, Other)).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("recipes");
        Assert.Equal(
            new[] { "seed-1", publicId }.Order(StringComparer.Ordinal),
            recipes.EnumerateArray().Select(r => r.GetProperty("id").GetString()).Order(StringComparer.Ordinal));
    }
}
