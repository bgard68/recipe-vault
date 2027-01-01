using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using RecipeVault.WebApi.Endpoints;
using Xunit;
using static RecipeVault.ApiTests.PublishingApi;

namespace RecipeVault.ApiTests;

/// <summary>
/// What the site's owner does over HTTP to let their recipes stand for the app's own, to turn those off and
/// to change where a recipe is public: who may, the exact answers, and every refusal.
/// </summary>
public sealed class BuiltInLinkEndpointTests
{
    private const string BuiltIns = "/api/publications/built-ins";
    private const string Chili = "seed-chili";
    private const string LinkChili = """{"changes":[{"builtInId":"seed-chili","recipeId":"r-1"}]}""";
    private const string DemoPlaces = """{"inDemo":true,"forNewAccounts":false}""";

    private static StringContent Json(string body, string type = "application/json") => new(body, Encoding.UTF8, type);

    private static Task<HttpResponseMessage> Change(PublishingApi site, string body, string? user = Owner) =>
        site.Send(HttpMethod.Put, BuiltIns, user, Json(body));

    private static Task<HttpResponseMessage> Places(PublishingApi site, string body, string recipeId = "r-1", string? user = Owner) =>
        site.Send(HttpMethod.Put, RouteOf(recipeId) + "/places", user, Json(body));

    private static async Task<string> Ok(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        return await response.Content.ReadAsStringAsync();
    }

    private static async Task<JsonElement> OkJson(HttpResponseMessage response) =>
        JsonSerializer.Deserialize<JsonElement>(await Ok(response));

    private static async Task AssertLimit(HttpResponseMessage response, string message, string code)
    {
        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error", "code"], Names(body));
        Assert.Equal((message, code), (body.GetProperty("error").GetString(), body.GetProperty("code").GetString()));
    }

    /// <summary>Puts a publication in the store without a request.</summary>
    private static async Task AddPublic(
        PublishingApi site, string recipeId, bool inDemo = true, bool forNewAccounts = false, int size = 0, int? photo = null)
    {
        var picture = photo is { } number ? TestJpeg.Photo(number) : null;
        var recipe = SampleOf(Owner, recipeId, recipeId) with { Steps = [new string('s', size)], Photo = picture?.Hash };
        site.Api.Repository.Add(recipe);
        Assert.True(await site.Api.PublicationStore.TrySaveAsync(
            new Publication(Owner, recipeId, PublicRecipe.NewId(), inDemo, forNewAccounts, false, "2026-01-02T03:04:05.000Z",
                PublicRecipeContent.From(recipe, includeNotes: false, includePhoto: picture is not null)),
            replaces: null,
            picture is null ? null : new PublicPhoto(picture.Hash, picture.Bytes),
            CancellationToken.None));
    }

    private static Func<string, Task> FailOn(string name) => call => call == name
        ? throw new RecipeStoreException(RecipeStoreFailureKind.Unavailable, null, null, new TimeoutException())
        : Task.CompletedTask;

    // ---- Who may

    [Theory]
    [InlineData(BuiltIns, LinkChili)]
    [InlineData("/api/recipes/r-1/publication/places", DemoPlaces)]
    public async Task Only_the_owner_is_let_in(string url, string body)
    {
        using var site = new PublishingApi();
        await site.Publish();
        site.Api.Repository.Add(SampleOf(Other, "r-1", "Theirs"));

        await AssertError(await site.Send(HttpMethod.Put, url, null, Json(body)), HttpStatusCode.Unauthorized, "Authentication required.");
        foreach (var user in new[] { Other, Owner.ToLowerInvariant() })
        {
            await AssertError(
                await site.Send(HttpMethod.Put, url, user, Json(body)), HttpStatusCode.Forbidden, "You do not have access to this resource.");
        }

        Assert.Null(site.Api.LinkStore.Stored);
        await Ok(await site.Send(HttpMethod.Put, url, Owner, Json(body)));
    }

    [Theory]
    [InlineData(BuiltIns, LinkChili)]
    [InlineData("/api/recipes/r-1/publication/places", DemoPlaces)]
    public async Task With_a_blank_setting_nobody_is_let_in(string url, string body)
    {
        using var site = new PublishingApi(owner: " ");

        Assert.Equal(HttpStatusCode.Unauthorized, (await site.Send(HttpMethod.Put, url, null, Json(body))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await site.Send(HttpMethod.Put, url, Owner, Json(body))).StatusCode);
        Assert.Null(site.Api.LinkStore.Stored);
    }

    // ---- GET /api/publications and PUT /api/publications/built-ins

    [Fact]
    public async Task The_list_has_the_limits_and_the_links_in_exactly_this_json()
    {
        using var site = new PublishingApi();
        Assert.Equal(
            """{"publications":[],"limit":50,"newAccountsLimit":20,"photosLimit":20,"builtIns":[]}""",
            await Ok(await site.Get("/api/publications", Owner)));

        const string links =
            """[{"builtInId":"seed-apple","recipeId":null,"hidden":true,"copiedPhoto":null,"keepBoth":[]},"""
            + """{"builtInId":"seed-chili","recipeId":"r-1","hidden":false,"copiedPhoto":"0123456789abcdef","keepBoth":["r-2"]}]""";
        site.Api.Repository.Add(SampleOf(Owner, "r-2", "Chili"));
        var changed = await Change(site, """
            {"changes":[
              {"builtInId":"seed-chili","recipeId":"r-1","copiedPhoto":"0123456789abcdef","keepBoth":["r-2"]},
              {"builtInId":"seed-apple","hidden":true}]}
            """);

        Assert.Equal($$"""{"builtIns":{{links}}}""", await Ok(changed));
        Assert.Equal(
            $$"""{"publications":[],"limit":50,"newAccountsLimit":20,"photosLimit":20,"builtIns":{{links}}}""",
            await Ok(await site.Get("/api/publications", Owner)));
    }

    [Fact]
    public async Task What_a_change_leaves_out_stays_null_unlinks_and_keep_both_adds()
    {
        using var site = new PublishingApi();
        site.Api.Repository.Add(SampleOf(Owner, "r-2", "Two"));
        site.Api.Repository.Add(SampleOf(Owner, "r-3", "Three"));
        await Ok(await Change(site, """{"changes":[{"builtInId":"seed-chili","recipeId":"r-1","copiedPhoto":"0123456789abcdef","keepBoth":["r-2"]}]}"""));

        const string add = """{"changes":[{"builtInId":"seed-chili","keepBoth":["r-3","r-2"]}]}""";
        const string added =
            """{"builtIns":[{"builtInId":"seed-chili","recipeId":"r-1","hidden":false,"copiedPhoto":"0123456789abcdef","keepBoth":["r-2","r-3"]}]}""";
        Assert.Equal(added, await Ok(await Change(site, add)));
        Assert.Equal(added, await Ok(await Change(site, add)));

        Assert.Equal(
            """{"builtIns":[{"builtInId":"seed-chili","recipeId":null,"hidden":false,"copiedPhoto":"0123456789abcdef","keepBoth":["r-2","r-3"]}]}""",
            await Ok(await Change(site, """{"changes":[{"builtInId":"seed-chili","recipeId":null}]}""")));
    }

    public static TheoryData<string> BadChanges()
    {
        static string One(string entry) => $$"""{"changes":[{{entry}}]}""";
        static string Id(string id) => One($$"""{"builtInId":"{{id}}","hidden":true}""");
        static string With(string fields) => One($$"""{"builtInId":"seed-chili",{{fields}}}""");
        return
        [
            "", "null", "[]", "{}", "\"changes\"", "{",
            """{"changes":null}""",
            """{"changes":{}}""",
            """{"changes":[]}""",
            One("null"), One("7"), One("[]"), One("{}"),
            One("""{"hidden":true}"""),
            One("""{"builtInId":null}"""),
            One("""{"builtInId":7}"""),
            Id(""), Id("seed-"), Id("chili"), Id("Seed-chili"), Id("seed-Chili"), Id("seed-pub-0123456789abcdef"),
            Id("__proto__"), Id("constructor"), Id("seed-__proto__"), Id("seed-chili\\n"), Id("seed-chili\\u0000"), Id("seed-ch\\u00efli"),
            Id("seed-../x"), Id("seed-" + new string('a', 61)), Id("\\ud83c"),
            With("\"recipeId\":7"), With("\"recipeId\":\"\""), With("\"recipeId\":[\"r-1\"]"),
            With("\"recipeId\":\"r-1\\r\\nFAKE\""), With($"\"recipeId\":\"{new string('r', 101)}\""),
            With("\"hidden\":null"), With("\"hidden\":\"true\""), With("\"hidden\":1"),
            With("\"copiedPhoto\":null"), With("\"copiedPhoto\":7"), With("\"copiedPhoto\":\"\""), With("\"copiedPhoto\":\"0123456789ABCDEF\""),
            With("\"copiedPhoto\":\"0123456789abcde\""), With("\"copiedPhoto\":\"0123456789abcdef0\""), With("\"copiedPhoto\":\"0123456789abcdeg\""),
            With("\"keepBoth\":null"), With("\"keepBoth\":\"r-1\""), With("\"keepBoth\":[null]"), With("\"keepBoth\":[7]"), With("\"keepBoth\":[\"\"]"),
            With("\"keepBoth\":[" + string.Join(',', Enumerable.Repeat("\"r-1\"", 21)) + "]"),
            One("""{"builtInId":"seed-chili","hidden":true},{"builtInId":"seed-chili","hidden":false}"""),
            One("""{"builtInId":"seed-chili","hidden":true},{"builtInId":"nonsense"}"""),
            One(string.Join(',', Enumerable.Range(0, 101).Select(i => $$"""{"builtInId":"seed-{{i}}","hidden":true}"""))),
        ];
    }

    [Theory]
    [MemberData(nameof(BadChanges))]
    public async Task A_body_that_is_not_right_is_400_and_reaches_no_store(string body)
    {
        using var site = new PublishingApi();

        var response = await Change(site, body);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(["error"], Names(await response.Content.ReadFromJsonAsync<JsonElement>()));
        Assert.Equal(0, site.Api.LinkStore.CallsOf(InMemoryBuiltInLinkStore.Save));
        Assert.DoesNotContain(site.Api.Logs.GetSnapshot(), r => r.Message.Contains("FAKE", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_body_too_large_or_of_another_type_is_refused()
    {
        using var site = new PublishingApi();
        var padded = LinkChili + new string(' ', BuiltInLinkEndpoints.MaxBodyBytes - LinkChili.Length);

        await AssertError(
            await Change(site, padded + " "), HttpStatusCode.RequestEntityTooLarge, "Request body is larger than 65536 bytes.");
        foreach (var url in new[] { BuiltIns, RouteOf() + "/places" })
        {
            await AssertError(
                await site.Send(HttpMethod.Put, url, Owner, Json(LinkChili, "text/plain")),
                HttpStatusCode.UnsupportedMediaType,
                "Content-Type must be application/json.");
            Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await site.Send(HttpMethod.Put, url, Owner)).StatusCode);
        }

        Assert.Null(site.Api.LinkStore.Stored);
        await Ok(await Change(site, padded));
    }

    /// <summary>The server does not know the recipes that only the demo has.</summary>
    [Fact]
    public async Task A_hundred_links_fit_and_one_more_does_not()
    {
        using var site = new PublishingApi();
        var all = string.Join(',', Enumerable.Range(0, 100).Select(i => $$"""{"builtInId":"seed-made-up-{{i}}","hidden":true}"""));

        Assert.Equal(100, (await OkJson(await Change(site, $$"""{"changes":[{{all}}]}"""))).GetProperty("builtIns").GetArrayLength());

        await AssertError(
            await Change(site, """{"changes":[{"builtInId":"seed-one-more","hidden":true}]}"""),
            HttpStatusCode.BadRequest,
            BuiltInLinkRules.TooManyLinksMessage);
        Assert.Equal(100, site.Api.LinkStore.Stored!.Links.Count);
    }

    [Theory]
    [InlineData("\"recipeId\":\"missing\"")]
    [InlineData("\"recipeId\":\"theirs\"")]
    [InlineData("\"keepBoth\":[\"r-1\",\"theirs\"]")]
    public async Task A_recipe_that_is_not_the_owners_is_404_and_no_change_is_made(string fields)
    {
        using var site = new PublishingApi();
        site.Api.Repository.Add(SampleOf(Other, "theirs", "Theirs"));

        await AssertError(
            await Change(site, $$"""{"changes":[{"builtInId":"seed-apple","hidden":true},{"builtInId":"seed-chili",{{fields}}}]}"""),
            HttpStatusCode.NotFound,
            "Recipe not found.");

        Assert.Null(site.Api.LinkStore.Stored);
    }

    [Fact]
    public async Task A_link_is_one_to_one_and_one_to_a_deleted_recipe_is_replaced()
    {
        using var site = new PublishingApi();
        site.Api.Repository.Add(SampleOf(Owner, "r-2", "Two"));
        await Ok(await Change(site, LinkChili));
        const string other = """{"changes":[{"builtInId":"seed-chili","recipeId":"r-2"}]}""";

        await AssertError(
            await Change(site, """{"changes":[{"builtInId":"seed-apple","recipeId":"r-1"}]}"""),
            HttpStatusCode.Conflict,
            BuiltInLinkService.StandsForAnotherMessage);
        await AssertError(await Change(site, other), HttpStatusCode.Conflict, BuiltInLinkService.HasAnotherCopyMessage);
        Assert.Equal("r-1", Assert.Single(site.Api.LinkStore.Stored!.Links).Value.RecipeId);

        site.Api.Repository.Remove(Owner, "r-1");
        await Ok(await Change(site, other));
        Assert.Equal("r-2", Assert.Single(site.Api.LinkStore.Stored!.Links).Value.RecipeId);
    }

    [Fact]
    public async Task Off_that_fails_half_way_is_503_shows_nothing_and_the_repeat_finishes_it()
    {
        using var site = new PublishingApi();
        await site.Publish();
        await Ok(await Change(site, LinkChili));
        const string off = """{"changes":[{"builtInId":"seed-chili","hidden":true}]}""";
        site.Api.PublicationStore.Before = FailOn(InMemoryPublicationStore.Delete);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Change(site, off)).StatusCode);
        Assert.Empty(await site.PublicRecipes());
        Assert.Single(site.Api.PublicationStore.All);

        site.Api.PublicationStore.Before = null;
        await Ok(await Change(site, off));
        Assert.Empty(site.Api.PublicationStore.All);
    }

    [Fact]
    public async Task A_busy_links_store_is_503_and_the_page_gets_no_half_answer()
    {
        using var site = new PublishingApi();
        site.Api.LinkStore.Before = FailOn(InMemoryBuiltInLinkStore.Get);

        foreach (var response in new[] { await Change(site, LinkChili), await site.Get("/api/publications", Owner), await site.Get(PublicList) })
        {
            Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
            Assert.Equal(["error"], Names(await response.Content.ReadFromJsonAsync<JsonElement>()));
        }

        Assert.Null(site.Api.LinkStore.Stored);
    }

    // ---- PUT /api/recipes/{id}/publication

    [Fact]
    public async Task The_apps_photo_is_said_only_when_it_is_used()
    {
        using var site = new PublishingApi();
        site.Api.Repository.Add(SampleOf(Owner, Chili, "Chili"));
        await Ok(await Change(site, """{"changes":[{"builtInId":"seed-chili","recipeId":"seed-chili"}]}"""));

        var without = await site.Publish("""{"inDemo":true,"forNewAccounts":false,"notes":null,"photo":null,"appPhoto":false}""", Chili);
        Assert.False(without.TryGetProperty("appPhoto", out _));

        var with = await site.Publish("""{"inDemo":true,"forNewAccounts":false,"notes":null,"photo":null,"appPhoto":true}""", Chili);
        Assert.Equal(
            ["recipeId", "publicId", "title", "inDemo", "forNewAccounts", "includesNotes", "photo", "publishedAt", "changed", "notesChanged", "photoChanged", "appPhoto"],
            Names(with));
        Assert.True(with.GetProperty("appPhoto").GetBoolean());
        Assert.False(with.GetProperty("changed").GetBoolean());

        await site.SavePhoto(1, Chili);
        var changed = (await OkJson(await site.Get("/api/publications", Owner))).GetProperty("publications")[0];
        Assert.True(changed.GetProperty("photoChanged").GetBoolean());
        Assert.True(changed.GetProperty("changed").GetBoolean());
    }

    [Theory]
    [InlineData("null", "null", HttpStatusCode.BadRequest)]
    [InlineData("null", "\"true\"", HttpStatusCode.BadRequest)]
    [InlineData("null", "1", HttpStatusCode.BadRequest)]
    [InlineData("\"0123456789abcdef\"", "true", HttpStatusCode.BadRequest)]
    [InlineData("null", "true", HttpStatusCode.BadRequest)]
    [InlineData("null", "true", HttpStatusCode.Conflict)]
    public async Task The_apps_photo_is_refused_when_it_cannot_be_it(string photo, string appPhoto, HttpStatusCode status)
    {
        using var site = new PublishingApi();
        if (status == HttpStatusCode.Conflict)
        {
            // Linked, but not the app's recipe itself and with no picture that is known to be the app's.
            await Ok(await Change(site, LinkChili));
        }

        var response = await site.Put($$"""{"inDemo":true,"forNewAccounts":false,"notes":null,"photo":{{photo}},"appPhoto":{{appPhoto}}}""");

        Assert.Equal(status, response.StatusCode);
        Assert.Empty(site.Api.PublicationStore.All);
    }

    [Fact]
    public async Task Each_limit_has_its_own_code()
    {
        using (var site = new PublishingApi())
        {
            for (var i = 0; i < PublicationLimits.MaxPublications; i++)
            {
                await AddPublic(site, $"p-{i}");
            }

            await AssertLimit(await site.Put(DemoOnly), PublicationLimits.FullMessage, "recipes");
        }

        using (var site = new PublishingApi())
        {
            for (var i = 0; i < PublicationLimits.MaxForNewAccounts; i++)
            {
                await AddPublic(site, $"p-{i}", inDemo: false, forNewAccounts: true, photo: i);
            }

            await AssertLimit(await site.Put(ForNewAccounts), PublicationLimits.NewAccountsCountMessage, "newAccounts");

            var hash = await site.SavePhoto(100);
            await AssertLimit(await site.Put(WithPhoto(hash)), PublicationLimits.PhotosFullMessage, "photos");

            // Without touching its content too.
            await site.Publish();
            await AssertLimit(
                await Places(site, """{"inDemo":true,"forNewAccounts":true}"""), PublicationLimits.NewAccountsCountMessage, "newAccounts");
        }

        using (var site = new PublishingApi())
        {
            for (var i = 0; i < 4; i++)
            {
                await AddPublic(site, $"p-{i}", forNewAccounts: true, size: 49_500);
            }

            site.Api.Repository.Add(SampleOf(Owner, "r-1", "Toast") with { Steps = [new string('s', 5_000)] });
            await AssertLimit(await site.Put(ForNewAccounts), PublicationLimits.NewAccountsFullMessage, "newAccounts");

            for (var i = 4; i < 8; i++)
            {
                await AddPublic(site, $"p-{i}", size: 49_500);
            }

            await AssertLimit(await site.Put(DemoOnly), PublicationLimits.TotalFullMessage, "total");
        }
    }

    // ---- PUT /api/recipes/{id}/publication/places

    [Fact]
    public async Task Places_change_only_where_it_is_public()
    {
        using var site = new PublishingApi();
        var hash = await site.SavePhoto(1);
        var before = await site.Publish(WithPhoto(hash));
        site.Api.Repository.Add(site.Api.Repository.All.Single() with { Title = "Not public yet" });

        var after = await OkJson(await Places(site, """{"inDemo":false,"forNewAccounts":true}"""));

        Assert.Equal(Names(before), Names(after));
        Assert.False(after.GetProperty("inDemo").GetBoolean());
        Assert.True(after.GetProperty("forNewAccounts").GetBoolean());
        Assert.True(after.GetProperty("changed").GetBoolean());
        foreach (var same in new[] { "recipeId", "publicId", "title", "photo", "publishedAt" })
        {
            Assert.Equal(before.GetProperty(same).GetString(), after.GetProperty(same).GetString());
        }

        Assert.Equal(HttpStatusCode.OK, (await site.Get("/api/public/photos/" + hash)).StatusCode);
    }

    [Theory]
    [InlineData("")]
    [InlineData("null")]
    [InlineData("[]")]
    [InlineData("{}")]
    [InlineData("""{"inDemo":true}""")]
    [InlineData("""{"forNewAccounts":true}""")]
    [InlineData("""{"inDemo":"true","forNewAccounts":true}""")]
    [InlineData("""{"inDemo":true,"forNewAccounts":null}""")]
    [InlineData("""{"inDemo":false,"forNewAccounts":false}""")]
    public async Task Places_that_do_not_say_both_or_say_neither_are_400(string body)
    {
        using var site = new PublishingApi();
        await site.Publish();

        Assert.Equal(HttpStatusCode.BadRequest, (await Places(site, body)).StatusCode);

        Assert.True(Assert.Single(site.Api.PublicationStore.All).InDemo);
    }

    [Fact]
    public async Task Places_of_what_is_not_public_are_404_and_make_nothing_public()
    {
        using var site = new PublishingApi();
        site.Api.Repository.Add(SampleOf(Other, "theirs", "Theirs"));

        foreach (var id in new[] { "r-1", "missing", "theirs", "%0D%0AFAKE", "__proto__" })
        {
            await AssertError(await Places(site, DemoPlaces, id), HttpStatusCode.NotFound, "Recipe not found.");
        }

        Assert.Equal(
            HttpStatusCode.RequestEntityTooLarge, (await Places(site, DemoPlaces + new string(' ', PublicationEndpoints.MaxPlacesBodyBytes))).StatusCode);
        Assert.Empty(site.Api.PublicationStore.All);
        Assert.DoesNotContain(site.Api.Logs.GetSnapshot(), r => r.Message.Contains("FAKE", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Places_have_the_limit_for_photos_and_links_the_general_one()
    {
        using var site = new PublishingApi(settings: [("RateLimiting:PhotosPerMinute", "1")]);

        Assert.Equal(HttpStatusCode.NotFound, (await Places(site, DemoPlaces)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Places(site, DemoPlaces)).StatusCode);
        await Ok(await Change(site, LinkChili));
        await Ok(await Change(site, LinkChili));
    }

    // ---- Logs

    [Fact]
    public async Task No_log_line_holds_an_id_or_a_title()
    {
        using var site = new PublishingApi();
        site.Api.Repository.Add(SampleOf(Owner, "SECRET-RECIPE-ID", "SECRET-TITLE"));
        await site.Publish(recipeId: "SECRET-RECIPE-ID");
        await Ok(await Change(site, """{"changes":[{"builtInId":"seed-chili","recipeId":"SECRET-RECIPE-ID"}]}"""));
        await Ok(await Places(site, """{"inDemo":true,"forNewAccounts":true}""", "SECRET-RECIPE-ID"));
        await Ok(await Change(site, """{"changes":[{"builtInId":"seed-chili","hidden":true}]}"""));
        await Ok(await site.Get("/api/publications", Owner));

        Assert.DoesNotContain(site.Api.Logs.GetSnapshot(), r => r.Message.Contains("SECRET", StringComparison.Ordinal)
            || r.Message.Contains(Chili, StringComparison.Ordinal));
    }
}
