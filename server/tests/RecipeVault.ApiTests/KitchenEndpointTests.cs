using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Infrastructure;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// GET and PUT of /api/meal-plan and /api/shopping-list: the documents, their versions
/// (<c>ETag</c>, <c>If-Match</c>), their limits as seen over HTTP, and who can reach them.
/// </summary>
public sealed class KitchenEndpointTests
{
    private const string Plan = "/api/meal-plan";
    private const string List = "/api/shopping-list";
    private const string None = "\"none\"";
    private const string EmptyPlan = """{"entries":[]}""";
    private const string SoupPlan = """{"entries":[{"id":"e-1","date":"2026-12-24","recipeId":"seed-1","title":"Soup","servings":4}]}""";
    private const string StewPlan = """{"entries":[{"id":"e-1","date":"2026-12-25","recipeId":"seed-2","title":"Stew","servings":6}]}""";
    private const string FlourList = """{"items":[{"id":"i-1","amount":"2","unit":"cups","item":"flour","checked":false,"sources":["Bread"]}]}""";

    private static HttpRequestMessage Put(string url, string json, params string[] ifMatch)
    {
        var request = new HttpRequestMessage(HttpMethod.Put, url) { Content = new StringContent(json, Encoding.UTF8, "application/json") };
        if (ifMatch.Length > 0)
        {
            request.Headers.TryAddWithoutValidation("If-Match", ifMatch);
        }

        return request;
    }

    private static Task<HttpResponseMessage> PutAsync(TestApi api, string url, string json, params string[] ifMatch) =>
        api.Client.SendAsync(Put(url, json, ifMatch));

    private static string ETag(HttpResponseMessage response) => Assert.Single(response.Headers.GetValues("ETag"));

    private static async Task<string> ErrorAsync(HttpResponseMessage response, HttpStatusCode status)
    {
        Assert.Equal(status, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        return body.GetProperty("error").GetString()!;
    }

    private static async Task AssertDocumentAsync(TestApi api, string url, string json, string etag)
    {
        var response = await api.Client.GetAsync(url);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(json, await response.Content.ReadAsStringAsync());
        Assert.Equal(etag, ETag(response));
    }

    [Theory]
    [InlineData(Plan, EmptyPlan, SoupPlan)]
    [InlineData(List, """{"items":[]}""", FlourList)]
    public async Task A_document_starts_empty_is_saved_whole_and_read_back_with_its_version(string url, string empty, string filled)
    {
        using var api = TestApi.LocalDev();
        await AssertDocumentAsync(api, url, empty, None);

        var saved = await PutAsync(api, url, filled, None);

        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        Assert.Equal(filled, await saved.Content.ReadAsStringAsync());
        Assert.True(saved.Headers.CacheControl!.NoStore);
        Assert.NotEqual(None, ETag(saved));
        await AssertDocumentAsync(api, url, filled, ETag(saved));

        var cleared = await PutAsync(api, url, empty, ETag(saved));
        Assert.Equal(HttpStatusCode.OK, cleared.StatusCode);
        Assert.NotEqual(ETag(saved), ETag(cleared));

        // Emptied is not the same as never saved: it keeps a version.
        await AssertDocumentAsync(api, url, empty, ETag(cleared));
        Assert.True((await api.Client.GetAsync(url)).Headers.CacheControl!.NoStore);
    }

    [Theory]
    [InlineData(Plan, SoupPlan)]
    [InlineData(List, FlourList)]
    public async Task Without_If_Match_a_save_is_428_and_writes_nothing(string url, string json)
    {
        using var api = TestApi.LocalDev();

        var error = await ErrorAsync(await PutAsync(api, url, json), HttpStatusCode.PreconditionRequired);

        Assert.StartsWith("If-Match is required.", error, StringComparison.Ordinal);
        Assert.Empty(api.Documents.Keys);
    }

    [Theory]
    [InlineData("*")]
    [InlineData("none")]
    [InlineData("\"none\", \"other\"")]
    [InlineData("\"none\"", "\"none\"")]
    [InlineData("\"with space \"")]
    public async Task An_If_Match_that_is_not_one_tag_is_400_whether_or_not_there_is_a_document(params string[] ifMatch)
    {
        using var api = TestApi.LocalDev();
        Assert.Equal("If-Match must be one quoted entity tag.", await ErrorAsync(await PutAsync(api, Plan, SoupPlan, ifMatch), HttpStatusCode.BadRequest));
        Assert.Empty(api.Documents.Keys);

        var version = ETag(await PutAsync(api, Plan, SoupPlan, None));
        await ErrorAsync(await PutAsync(api, Plan, StewPlan, ifMatch), HttpStatusCode.BadRequest);
        await AssertDocumentAsync(api, Plan, SoupPlan, version);
    }

    [Theory]
    [InlineData("\"none\"")]
    [InlineData("\"some-other-version\"")]
    [InlineData("\"\"")]
    [InlineData("\"*\"")]
    public async Task A_version_that_is_not_the_current_one_is_412_with_the_current_ETag(string ifMatch)
    {
        using var api = TestApi.LocalDev();
        var version = ETag(await PutAsync(api, Plan, SoupPlan, None));

        var refused = await PutAsync(api, Plan, StewPlan, ifMatch);

        await ErrorAsync(refused, HttpStatusCode.PreconditionFailed);
        Assert.Equal(version, ETag(refused));
        await AssertDocumentAsync(api, Plan, SoupPlan, version);
    }

    [Fact]
    public async Task A_weak_tag_never_matches()
    {
        using var api = TestApi.LocalDev();
        await ErrorAsync(await PutAsync(api, Plan, SoupPlan, "W/" + None), HttpStatusCode.PreconditionFailed);

        var version = ETag(await PutAsync(api, Plan, SoupPlan, None));
        await ErrorAsync(await PutAsync(api, Plan, StewPlan, "W/" + version), HttpStatusCode.PreconditionFailed);
    }

    [Fact]
    public async Task A_repeat_of_a_saved_PUT_is_412_even_with_the_same_content()
    {
        using var api = TestApi.LocalDev();
        var first = ETag(await PutAsync(api, Plan, SoupPlan, None));
        await ErrorAsync(await PutAsync(api, Plan, SoupPlan, None), HttpStatusCode.PreconditionFailed);

        var second = ETag(await PutAsync(api, Plan, SoupPlan, first));
        var repeat = await PutAsync(api, Plan, SoupPlan, first);

        await ErrorAsync(repeat, HttpStatusCode.PreconditionFailed);
        Assert.Equal(second, ETag(repeat));
    }

    [Fact]
    public async Task A_real_tag_when_there_is_no_document_is_412_with_none()
    {
        using var api = TestApi.LocalDev();

        var refused = await PutAsync(api, Plan, StewPlan, "\"a-version-of-a-deleted-plan\"");

        await ErrorAsync(refused, HttpStatusCode.PreconditionFailed);
        Assert.Equal(None, ETag(refused));
        await AssertDocumentAsync(api, Plan, EmptyPlan, None);
    }

    [Fact]
    public async Task Of_first_saves_at_once_one_wins_and_the_others_get_412_with_the_winners_ETag()
    {
        using var api = TestApi.LocalDev();

        var responses = await Task.WhenAll(Enumerable.Range(1, 6).Select(i =>
            PutAsync(api, Plan, SoupPlan.Replace("Soup", $"Writer {i}", StringComparison.Ordinal), None)));

        var winner = Assert.Single(responses, r => r.StatusCode == HttpStatusCode.OK);
        Assert.All(responses.Where(r => r != winner), r =>
        {
            Assert.Equal(HttpStatusCode.PreconditionFailed, r.StatusCode);
            Assert.Equal(ETag(winner), ETag(r));
        });
        await AssertDocumentAsync(api, Plan, await winner.Content.ReadAsStringAsync(), ETag(winner));
    }

    /// <summary>The other save lands after this one read the current version, so only the store's own condition can catch it.</summary>
    [Fact]
    public async Task A_change_between_the_check_and_the_write_is_412_and_is_not_overwritten()
    {
        using var api = TestApi.LocalDev();
        var version = ETag(await PutAsync(api, Plan, SoupPlan, None));
        string? other = null;
        api.Documents.BeforeNextWrite = () => other = ETag(PutAsync(api, Plan, StewPlan, version).GetAwaiter().GetResult());

        var refused = await PutAsync(api, Plan, EmptyPlan, version);

        await ErrorAsync(refused, HttpStatusCode.PreconditionFailed);
        Assert.Equal(other, ETag(refused));
        await AssertDocumentAsync(api, Plan, StewPlan, other!);
    }

    [Theory]
    [InlineData(Plan, "{", "Invalid JSON body.")]
    [InlineData(Plan, "", "Invalid JSON body.")]
    [InlineData(Plan, """{"entries":[{"id":"\ud83c"}]}""", "Invalid JSON body.")]
    [InlineData(Plan, "null", "Expected { \"entries\": [...] }.")]
    [InlineData(Plan, "[]", "Expected { \"entries\": [...] }.")]
    [InlineData(Plan, "{}", "Expected { \"entries\": [...] }.")]
    [InlineData(Plan, """{"Entries":[]}""", "Expected { \"entries\": [...] }.")]
    [InlineData(Plan, """{"entries":{"length":0}}""", "Expected { \"entries\": [...] }.")]
    [InlineData(List, """{"entries":[]}""", "Expected { \"items\": [...] }.")]
    [InlineData(Plan, """{"entries":[null]}""", "Entry 1 id must be 1 to 100 letters, digits, hyphens or underscores.")]
    [InlineData(Plan, """{"entries":[{"id":{"$ne":1}}]}""", "Entry 1 id must be 1 to 100 letters, digits, hyphens or underscores.")]
    [InlineData(Plan, """{"entries":[{"id":"../../x"}]}""", "Entry 1 id must be 1 to 100 letters, digits, hyphens or underscores.")]
    [InlineData(Plan, """{"entries":[{"id":"e","date":20261224}]}""", "Entry 1 date must be a real day written as YYYY-MM-DD.")]
    [InlineData(Plan, """{"entries":[{"id":"e","date":"2026-02-30"}]}""", "Entry 1 date must be a real day written as YYYY-MM-DD.")]
    [InlineData(Plan, """{"entries":[{"id":"e","date":"2026-12-24","recipeId":"r","title":["x"]}]}""", "Entry 1 title must be text.")]
    [InlineData(Plan, """{"entries":[{"id":"e","date":"2026-12-24","recipeId":"r","title":"x","servings":"4"}]}""", "Entry 1 servings must be a whole number from 1 to 100.")]
    [InlineData(Plan, """{"entries":[{"id":"e","date":"2026-12-24","recipeId":"r","title":"x","servings":101}]}""", "Entry 1 servings must be a whole number from 1 to 100.")]
    [InlineData(Plan, """{"entries":[{"id":"e","date":"2026-12-24","recipeId":"r","title":"x","servings":1e999}]}""", "Entry 1 servings must be a whole number from 1 to 100.")]
    [InlineData(List, """{"items":[{"id":"i","amount":2}]}""", "Item 1 amount must be text.")]
    [InlineData(List, """{"items":[{"id":"i","amount":"","unit":"","item":"  "}]}""", "Item 1 item must not be blank.")]
    [InlineData(List, """{"items":[{"id":"i","amount":"","unit":"","item":"x","checked":"yes"}]}""", "Item 1 checked must be true or false.")]
    [InlineData(List, """{"items":[{"id":"i","amount":"","unit":"","item":"x","checked":true,"sources":"Bread"}]}""", "Item 1 sources must be a list.")]
    [InlineData(List, """{"items":[{"id":"i","amount":"","unit":"","item":"x","checked":true,"sources":[1]}]}""", "Item 1 source 1 must be text.")]
    public async Task A_body_that_breaks_a_rule_is_400_and_writes_nothing(string url, string json, string error)
    {
        using var api = TestApi.LocalDev();

        Assert.Equal(error, await ErrorAsync(await PutAsync(api, url, json, None), HttpStatusCode.BadRequest));

        Assert.Empty(api.Documents.Keys);
        Assert.Empty(api.ErrorLogs());
    }

    [Fact]
    public async Task Unknown_fields_are_left_out_and_markup_comes_back_as_plain_data()
    {
        using var api = TestApi.LocalDev();
        const string json = """
            {"userId":"someone-else","items":[{"id":"i-1","amount":"","unit":"","item":"<img src=x onerror=alert(1)>","checked":false,"sources":[],"userId":"x","__proto__":{"a":1}}]}
            """;

        var saved = await (await PutAsync(api, List, json, None)).Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal(["items"], saved.EnumerateObject().Select(p => p.Name));
        var item = saved.GetProperty("items")[0];
        Assert.Equal(["id", "amount", "unit", "item", "checked", "sources"], item.EnumerateObject().Select(p => p.Name));
        Assert.Equal("<img src=x onerror=alert(1)>", item.GetProperty("item").GetString());
        Assert.Equal([("local-dev-user", "shopping-list")], api.Documents.Keys);
    }

    [Fact]
    public async Task Another_content_type_is_415()
    {
        using var api = TestApi.LocalDev();
        var request = Put(Plan, SoupPlan, None);
        request.Content!.Headers.ContentType = new MediaTypeHeaderValue("text/plain");

        await ErrorAsync(await api.Client.SendAsync(request), HttpStatusCode.UnsupportedMediaType);
    }

    private static string FullListJson(string item, string[] sources) => JsonSerializer.Serialize(new
    {
        items = Enumerable.Range(0, 300).Select(i => new
        {
            id = $"00000000-0000-4000-8000-{i:000000000000}",
            amount = "1 1/2",
            unit = "tablespoons",
            item,
            @checked = false,
            sources,
        }),
    });

    /// <summary>A full list of long but believable items must be savable, with room to spare.</summary>
    [Fact]
    public async Task A_full_list_of_realistic_items_is_well_inside_the_size_limit()
    {
        using var api = TestApi.LocalDev();
        var json = FullListJson(
            "extra-virgin olive oil, plus a little more for serving",
            ["Slow-roasted tomato and basil soup", "Sunday roast chicken with lemon and thyme", "Green salad with toasted seeds"]);
        Assert.Equal(87_011,Encoding.UTF8.GetByteCount(json));

        Assert.Equal(HttpStatusCode.OK, (await PutAsync(api, List, json, None)).StatusCode);
    }

    [Fact]
    public async Task A_list_within_every_count_but_over_256_KiB_is_413_and_writes_nothing()
    {
        using var api = TestApi.LocalDev();
        var json = FullListJson(new string('x', 300), Enumerable.Repeat(new string('y', 200), 10).ToArray());

        Assert.Equal(
            "Request body is larger than 262144 bytes.",
            await ErrorAsync(await PutAsync(api, List, json, None), HttpStatusCode.RequestEntityTooLarge));
        Assert.Empty(api.Documents.Keys);
    }

    [Theory]
    [InlineData(Plan, SoupPlan)]
    [InlineData(List, FlourList)]
    public async Task A_body_of_exactly_256_KiB_is_accepted_and_one_byte_more_is_413(string url, string json)
    {
        using var api = TestApi.LocalDev();

        await ErrorAsync(await PutAsync(api, url, json.PadRight((256 * 1024) + 1), None), HttpStatusCode.RequestEntityTooLarge);
        Assert.Equal(HttpStatusCode.OK, (await PutAsync(api, url, json.PadRight(256 * 1024), None)).StatusCode);
    }

    /// <summary>
    /// Stored JSON writes an apostrophe as six bytes, so a body inside the limit grows. It must
    /// still be under Cosmos DB's 2 MB per document, or it would be a 500 there.
    /// </summary>
    [Fact]
    public async Task A_body_at_the_limit_of_the_characters_that_grow_most_still_fits_one_stored_document()
    {
        using var api = TestApi.LocalDev();
        var quotes = new string('\'', 195);
        var items = string.Join(",", Enumerable.Range(0, 300).Select(i =>
            $$"""{"id":"{{i}}","amount":"","unit":"","item":"x","checked":true,"sources":["{{quotes}}","{{quotes}}","{{quotes}}","{{quotes}}"]}"""));
        var json = $$"""{"items":[{{items}}]}""";
        Assert.InRange(json.Length, 250_000, 256 * 1024);

        var saved = await PutAsync(api, List, json, None);

        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var document = await saved.Content.ReadFromJsonAsync<ShoppingList>();
        Assert.InRange(JsonSerializer.SerializeToUtf8Bytes(document, RecipeJson.Options).Length, 1_400_000, 1_600_000);
    }

    [Fact]
    public async Task Each_user_has_their_own_documents()
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntra(tenant);
        async Task<HttpResponseMessage> As(string user, HttpRequestMessage request)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue(
                "Bearer", tenant.Token(new Dictionary<string, object> { ["oid"] = user, ["name"] = user }));
            return await api.Client.SendAsync(request);
        }

        var version = ETag(await As("user-a", Put(Plan, SoupPlan, None)));

        var theirs = await As("user-b", new HttpRequestMessage(HttpMethod.Get, Plan));
        Assert.Equal(EmptyPlan, await theirs.Content.ReadAsStringAsync());
        Assert.Equal(None, ETag(theirs));

        // Even with the owner's version, another user's write only ever meets their own document.
        var crossed = await As("user-b", Put(Plan, StewPlan, version));
        Assert.Equal(HttpStatusCode.PreconditionFailed, crossed.StatusCode);
        Assert.Equal(None, ETag(crossed));
        var mine = await As("user-a", new HttpRequestMessage(HttpMethod.Get, Plan));
        Assert.Equal(SoupPlan, await mine.Content.ReadAsStringAsync());
    }

    [Theory]
    [InlineData(Plan)]
    [InlineData(List)]
    public async Task Anonymous_callers_get_401(string url)
    {
        using var api = TestApi.Create("Production");

        Assert.Equal(HttpStatusCode.Unauthorized, (await api.Client.GetAsync(url)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await PutAsync(api, url, SoupPlan, None)).StatusCode);
        Assert.Empty(api.Documents.Keys);
    }

    [Fact]
    public async Task The_rate_limit_applies()
    {
        using var api = TestApi.LocalDev(("RateLimiting:UserPermitsPerMinute", "2"));

        Assert.Equal(HttpStatusCode.OK, (await api.Client.GetAsync(Plan)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await PutAsync(api, List, FlourList, None)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await api.Client.GetAsync(List)).StatusCode);
    }

    [Fact]
    public async Task No_log_line_holds_what_was_sent()
    {
        using var api = TestApi.LocalDev();
        await PutAsync(api, List, FlourList.Replace("flour", "private-item", StringComparison.Ordinal), None);
        await PutAsync(api, List, FlourList.Replace("\"2\"", "\"private-item\\r\\n" + new string('x', 300) + "\"", StringComparison.Ordinal), None);
        await PutAsync(api, List, "{\"items\":[{\"id\":\"private-item !\"}]}", None);
        await api.Client.GetAsync(List);

        Assert.DoesNotContain(api.Logs.GetSnapshot(), r => r.Message.Contains("private-item", StringComparison.Ordinal));
    }

    [Fact]
    public async Task The_browser_app_may_send_If_Match_and_read_the_ETag()
    {
        using var api = TestApi.HostSettings("Production", ("Cors:AllowedOrigins:0", "https://app.example.com"));
        using var preflight = new HttpRequestMessage(HttpMethod.Options, Plan);
        preflight.Headers.Add("Origin", "https://app.example.com");
        preflight.Headers.Add("Access-Control-Request-Method", "PUT");
        preflight.Headers.Add("Access-Control-Request-Headers", "authorization,content-type,if-match");

        var allowed = await api.Client.SendAsync(preflight);

        Assert.Equal("https://app.example.com", Assert.Single(allowed.Headers.GetValues("Access-Control-Allow-Origin")));
        Assert.Contains("PUT", string.Join(",", allowed.Headers.GetValues("Access-Control-Allow-Methods")), StringComparison.Ordinal);
        Assert.Contains("If-Match", string.Join(",", allowed.Headers.GetValues("Access-Control-Allow-Headers")), StringComparison.OrdinalIgnoreCase);

        using var get = new HttpRequestMessage(HttpMethod.Get, Plan);
        get.Headers.Add("Origin", "https://app.example.com");
        var response = await api.Client.SendAsync(get);
        Assert.Contains("ETag", string.Join(",", response.Headers.GetValues("Access-Control-Expose-Headers")), StringComparison.OrdinalIgnoreCase);
    }
}
