using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Application.Sharing;
using Xunit;
using static RecipeVault.ApiTests.SharingApi;

namespace RecipeVault.ApiTests;

/// <summary>
/// Sharing over HTTP: the owner's three routes, and <c>POST /api/shared</c>, the one endpoint that
/// shows a user's data without a sign-in. What it shows, and that every link that does not work
/// gets the same answer.
/// </summary>
public sealed class SharingEndpointTests
{
    [Fact]
    public async Task The_owner_turns_a_link_on_replaces_it_and_turns_it_off()
    {
        using var api = Api();
        Assert.False(await IsShared(api));

        var old = await TurnOn(api);
        Assert.Matches("^[A-Za-z0-9_-]{43}$", old);
        Assert.True(await IsShared(api));
        Assert.Equal(HttpStatusCode.OK, (await Open(api, old)).StatusCode);

        var current = await TurnOn(api);
        await AssertDead(await Open(api, old));
        Assert.Equal(HttpStatusCode.OK, (await Open(api, current)).StatusCode);

        for (var i = 0; i < 2; i++)
        {
            var off = await api.Client.DeleteAsync("/api/recipes/r-1/share");
            Assert.Equal(HttpStatusCode.NoContent, off.StatusCode);
        }

        Assert.False(await IsShared(api));
        await AssertDead(await Open(api, current));
    }

    [Fact]
    public async Task A_shared_recipe_holds_only_the_listed_fields()
    {
        using var api = Api();
        var response = await Open(api, await TurnOn(api));

        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        Assert.Null(response.Headers.ETag);
        var text = await response.Content.ReadAsStringAsync();
        var root = JsonDocument.Parse(text).RootElement;
        Assert.Equal(["recipe", "reportEmail"], root.EnumerateObject().Select(p => p.Name));
        Assert.Equal(ReportEmail, root.GetProperty("reportEmail").GetString());
        var body = root.GetProperty("recipe");
        Assert.Equal(
            ["category", "cookTime", "description", "difficulty", "ingredients", "prepTime", "servings", "sourceUrl", "steps", "tags", "title"],
            body.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        Assert.Equal(
            ["amount", "id", "item", "unit"],
            body.GetProperty("ingredients")[0].EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        Assert.DoesNotContain("SECRET", text, StringComparison.Ordinal);
        Assert.DoesNotContain(Me, text, StringComparison.Ordinal);
        Assert.DoesNotContain("r-1", text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Malformed_unknown_turned_off_replaced_and_deleted_links_get_the_same_answer()
    {
        using var api = Api();
        api.Repository.Add(Private(Me, "r-2"));
        var replaced = await TurnOn(api);
        var turnedOff = await TurnOn(api);
        await api.Client.DeleteAsync("/api/recipes/r-1/share");
        var deleted = await TurnOn(api, "r-2");
        Assert.Equal(HttpStatusCode.OK, (await api.Client.DeleteAsync("/api/recipes/r-2")).StatusCode);

        var expected = await Fingerprint(await Open(api, Unknown));
        Assert.StartsWith("404", expected, StringComparison.Ordinal);
        foreach (var token in new[] { "short", replaced, turnedOff, deleted })
        {
            Assert.Equal(expected, await Fingerprint(await Open(api, token)));
        }
    }

    public static TheoryData<string> HostileBodies => new()
    {
        "",
        "{",
        "null",
        "[]",
        "\"" + Unknown + "\"",
        "{}",
        "{\"token\":null}",
        "{\"token\":123}",
        "{\"token\":{\"$ne\":null}}",
        "{\"token\":[\"" + Unknown + "\"]}",
        "{\"token\":\"\"}",
        "{\"token\":\"\\ud83c\"}",
        "{\"token\":\"" + Unknown + "\\n\"}",
        "{\"token\":\"" + Unknown + "=\"}",
        "{\"token\":\"' OR 1=1 -- AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\"}",
        "{\"token\":\"../../../../../../../../../../../../../etc/pwd\"}",
        "{\"token\":\"share:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\"}",
        "{\"token\":\"AAAAAAAAAAAAAAAAAAAAA\\r\\nforged: log lineAAAAAA\"}",
        "{\"token\":\"" + new string('A', 2000) + "\"}",

        // Over the size limit, although its token is well-formed.
        "{\"token\":\"" + Unknown + "\",\"more\":\"" + new string('A', 1024) + "\"}",
    };

    [Theory]
    [MemberData(nameof(HostileBodies))]
    public async Task A_hostile_body_gets_the_usual_404_without_any_store_read(string body)
    {
        using var api = Api();
        await TurnOn(api);
        var expected = await Fingerprint(await Open(api, Unknown));
        api.ShareStore.ResetCalls();

        Assert.Equal(expected, await Fingerprint(await OpenRaw(api, body)));

        Assert.Equal(0, api.ShareStore.Calls);
        Assert.Empty(api.ErrorLogs());
    }

    [Fact]
    public async Task A_body_that_is_not_declared_as_json_is_415()
    {
        using var api = Api();
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await OpenRaw(api, "{}", type: "text/plain")).StatusCode);
    }

    [Fact]
    public async Task Turning_sharing_on_needs_no_body_but_refuses_one_that_is_not_json()
    {
        using var api = Api();
        Task<HttpResponseMessage> Post(string type) =>
            api.Client.PostAsync("/api/recipes/r-1/share", new StringContent("{}", Encoding.UTF8, type));

        Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await Post("text/plain")).StatusCode);
        Assert.Empty(api.ShareStore.Shares);
        Assert.Equal(HttpStatusCode.OK, (await Post("application/json")).StatusCode);
    }

    [Fact]
    public async Task Neither_the_token_nor_its_hash_reaches_a_log_even_when_the_store_fails()
    {
        using var api = Api();
        var token = await TurnOn(api);
        await Open(api, token);
        api.Repository.FailWith = new IOException("Simulated.");
        Assert.Equal(HttpStatusCode.InternalServerError, (await Open(api, token)).StatusCode);

        Assert.NotEmpty(api.ErrorLogs());
        foreach (var record in api.Logs.GetSnapshot())
        {
            var text = record.Message + record.Exception + string.Join('|', record.StructuredState ?? []);
            Assert.DoesNotContain(token, text, StringComparison.Ordinal);
            Assert.DoesNotContain(ShareToken.Hash(token), text, StringComparison.Ordinal);
        }
    }

    [Theory]
    [InlineData("GET", "/api/recipes/r-1/share")]
    [InlineData("POST", "/api/recipes/r-1/share")]
    [InlineData("DELETE", "/api/recipes/r-1/share")]
    public async Task The_owners_routes_need_a_sign_in(string method, string url)
    {
        using var api = TestApi.Create("Production");

        var response = await api.Client.SendAsync(new HttpRequestMessage(new HttpMethod(method), url));

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal(0, api.ShareStore.Calls);
    }

    private static Task<HttpResponseMessage> SendAs(TestApi api, FakeEntraTenant tenant, string oid, HttpMethod method, string url)
    {
        var request = new HttpRequestMessage(method, url);
        request.Headers.Authorization = new AuthenticationHeaderValue(
            "Bearer", tenant.Token(new Dictionary<string, object> { ["oid"] = oid, ["name"] = "N" }));
        return api.Client.SendAsync(request);
    }

    [Fact]
    public async Task Another_user_cannot_change_or_learn_anything_and_a_stranger_can_open_the_link()
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntra(tenant, settings: [("Sharing:ReportEmail", ReportEmail)]);
        api.Repository.Add(Private("user-a"));
        const string url = "/api/recipes/r-1/share";
        var on = await SendAs(api, tenant, "user-a", HttpMethod.Post, url);
        var token = (await on.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("token").GetString()!;

        // The same answers for user A's shared recipe as for one that does not exist.
        foreach (var method in new[] { HttpMethod.Get, HttpMethod.Post, HttpMethod.Delete })
        {
            Assert.Equal(
                await Fingerprint(await SendAs(api, tenant, "user-b", method, "/api/recipes/none/share")),
                await Fingerprint(await SendAs(api, tenant, "user-b", method, url)));
        }

        Assert.Equal(HttpStatusCode.NotFound, (await SendAs(api, tenant, "user-b", HttpMethod.Post, url)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Open(api, token)).StatusCode);
    }

    [Theory]
    [InlineData("share:")]
    [InlineData("share:0000000000000000000000000000000000000000000000000000000000000000")]
    [InlineData("SHARE:x")]
    public async Task A_user_id_in_the_form_of_a_lookup_partition_is_not_a_user(string oid)
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntra(tenant);
        api.Repository.Add(Private(oid));

        foreach (var url in new[] { "/api/recipes", "/api/recipes/r-1", "/api/recipes/r-1/share", "/api/auth/me" })
        {
            Assert.Equal(HttpStatusCode.Unauthorized, (await SendAs(api, tenant, oid, HttpMethod.Get, url)).StatusCode);
        }

        Assert.Equal(HttpStatusCode.Unauthorized, (await SendAs(api, tenant, oid, HttpMethod.Post, "/api/recipes/r-1/share")).StatusCode);
        Assert.Equal(0, api.ShareStore.Calls);
    }

    [Fact]
    public async Task Resetting_the_samples_ends_a_samples_link_and_removes_its_records()
    {
        using var api = Api();
        api.Samples.Originals = [Private(string.Empty, "seed-a")];

        // The user's copy, with its creation time in the past.
        api.Repository.Add(Private(Me, "seed-a"));
        var sample = await TurnOn(api, "seed-a");
        var own = await TurnOn(api);

        var reset = await api.Client.PostAsJsonAsync("/api/recipes/samples/restore", new { mode = "reset" });

        Assert.Equal(HttpStatusCode.OK, reset.StatusCode);
        Assert.Equal(1, (await reset.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("restoredCount").GetInt32());
        await AssertDead(await Open(api, sample));
        Assert.Equal(HttpStatusCode.OK, (await Open(api, own)).StatusCode);
        Assert.Equal("r-1", Assert.Single(api.ShareStore.Shares).RecipeId);
        Assert.Equal("r-1", Assert.Single(api.ShareStore.Lookups).Lookup.RecipeId);
    }

    [Fact]
    public async Task Deleting_the_recipe_or_all_data_ends_the_link_and_removes_the_records()
    {
        using var api = Api();
        api.Repository.Add(Private(Me, "r-2"));
        var first = await TurnOn(api);
        var second = await TurnOn(api, "r-2");

        await api.Client.DeleteAsync("/api/recipes/r-1");
        await AssertDead(await Open(api, first));
        Assert.Equal("r-2", Assert.Single(api.ShareStore.Shares).RecipeId);

        var all = new HttpRequestMessage(HttpMethod.Delete, "/api/me/data");
        all.Headers.Add("X-Confirm-Delete-All", "delete-all-my-recipes");
        Assert.Equal(HttpStatusCode.OK, (await api.Client.SendAsync(all)).StatusCode);
        await AssertDead(await Open(api, second));
        Assert.Empty(api.ShareStore.Shares);
        Assert.Empty(api.ShareStore.Lookups);
    }

    [Theory]
    [InlineData("http")]
    [InlineData("https")]
    public async Task The_response_with_the_token_is_never_compressed_and_the_shared_recipe_is(string scheme)
    {
        using var api = Api();
        HttpRequestMessage Request(string path, string? json)
        {
            var request = new HttpRequestMessage(HttpMethod.Post, $"{scheme}://localhost{path}");
            request.Headers.AcceptEncoding.Add(new StringWithQualityHeaderValue("br"));
            request.Content = json is null ? null : new StringContent(json, Encoding.UTF8, "application/json");
            return request;
        }

        var on = await api.Client.SendAsync(Request("/api/recipes/r-1/share", null));
        Assert.Empty(on.Content.Headers.ContentEncoding);
        var token = (await on.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("token").GetString();

        var shared = await api.Client.SendAsync(Request("/api/shared", JsonSerializer.Serialize(new { token })));
        Assert.Equal(["br"], shared.Content.Headers.ContentEncoding);
    }
}
