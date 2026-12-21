using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using RecipeVault.WebApi.Http;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The Idempotency-Key contract on POST /api/recipes and POST /api/recipes/import, after the IETF
/// draft (draft-ietf-httpapi-idempotency-key-header, not an RFC): a bad key is 400, a repeat saves
/// nothing more and replays with <c>Idempotent-Replayed: true</c>, the key with another body is
/// 422, and a request without the header behaves as it always did.
/// </summary>
public sealed class IdempotencyKeyTests : IDisposable
{
    private const string Key = "00000000-0000-4000-8000-000000000001";
    private const string Soup = """{"title":"Soup","ingredients":[{"amount":"1","unit":"l","item":"stock"}]}""";
    private const string ImportBody = """[{"title":"Soup"},{"title":"Stew"}]""";
    private const string InvalidKeyMessage = "Idempotency-Key must be sent once, as 16 to 64 letters, digits, '-' or '_'.";

    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    private Task<HttpResponseMessage> PostAsync(string url, string json, params string[] keys)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };
        foreach (var key in keys)
        {
            request.Headers.TryAddWithoutValidation("Idempotency-Key", key);
        }

        return _api.Client.SendAsync(request);
    }

    private static async Task AssertError(HttpResponseMessage response, HttpStatusCode status, string message)
    {
        Assert.Equal(status, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(message, body.GetProperty("error").GetString());
    }

    private static bool IsReplayed(HttpResponseMessage response) =>
        response.Headers.TryGetValues("Idempotent-Replayed", out var values) && values.Single() == "true";

    public static TheoryData<string, string, string> MalformedKeys()
    {
        var data = new TheoryData<string, string, string>();
        string[] keys = ["short", "has spaces in it, sixteen+", new string('a', 65), "0123456789abcdé!", "\"0123456789abcdef", "\"\""];
        foreach (var key in keys)
        {
            data.Add("/api/recipes", Soup, key);
            data.Add("/api/recipes/import", ImportBody, key);
        }

        return data;
    }

    [Theory]
    [MemberData(nameof(MalformedKeys))]
    public async Task A_malformed_key_is_400_and_saves_nothing(string url, string body, string key)
    {
        await AssertError(await PostAsync(url, body, key), HttpStatusCode.BadRequest, InvalidKeyMessage);

        Assert.Empty(_api.Repository.All);
        Assert.Empty(_api.IdempotencyStore.All);
    }

    [Theory]
    [InlineData("")]
    [InlineData("\"\"")]
    [InlineData("0123456789abcdef\r\nX-Injected: 1")]
    [InlineData("0123456789abcdef\n")]
    [InlineData("0123456789abcdef, 0123456789abcdef")]
    public void The_header_parser_refuses_values_a_client_cannot_put_on_the_wire_through_HttpClient(string value)
    {
        var context = new DefaultHttpContext();
        context.Request.Headers["Idempotency-Key"] = value;

        var (kind, key) = IdempotencyKeyHeader.Parse(context.Request);

        Assert.Equal(IdempotencyKeyKind.Invalid, kind);
        Assert.Null(key);
    }

    [Theory]
    [InlineData(Key, Key)]
    [InlineData("\"" + Key + "\"", Key)]
    public void The_header_parser_accepts_a_bare_or_quoted_key(string value, string expected)
    {
        var context = new DefaultHttpContext();
        context.Request.Headers["Idempotency-Key"] = value;

        var (kind, key) = IdempotencyKeyHeader.Parse(context.Request);

        Assert.Equal(IdempotencyKeyKind.Valid, kind);
        Assert.Equal(expected, key);
    }

    [Fact]
    public void No_header_is_absent_not_invalid()
    {
        var (kind, key) = IdempotencyKeyHeader.Parse(new DefaultHttpContext().Request);

        Assert.Equal(IdempotencyKeyKind.Absent, kind);
        Assert.Null(key);
    }

    [Fact]
    public async Task Two_key_headers_are_400()
    {
        var response = await PostAsync("/api/recipes", Soup, Key, "test-key-bbbbbbbb");

        await AssertError(response, HttpStatusCode.BadRequest, InvalidKeyMessage);
        Assert.Empty(_api.Repository.All);
    }

    [Fact]
    public async Task A_bad_key_is_never_written_to_the_logs()
    {
        const string hostile = "evil\r\nFAKE-LOG-LINE-0123456789";

        await PostAsync("/api/recipes", Soup, hostile);

        Assert.DoesNotContain(_api.Logs.GetSnapshot(), r => r.Message.Contains("FAKE-LOG-LINE", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_repeated_create_saves_once_and_replays_the_first_response()
    {
        var first = await PostAsync("/api/recipes", Soup, Key);
        var repeat = await PostAsync("/api/recipes", Soup, Key);

        Assert.Equal(HttpStatusCode.Created, first.StatusCode);
        Assert.Equal(HttpStatusCode.Created, repeat.StatusCode);
        Assert.False(IsReplayed(first));
        Assert.True(IsReplayed(repeat));
        var a = await first.Content.ReadFromJsonAsync<JsonElement>();
        var b = await repeat.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(a.GetProperty("id").GetString(), b.GetProperty("id").GetString());
        Assert.Equal(a.ToString(), b.ToString());
        Assert.Equal(first.Headers.ETag, repeat.Headers.ETag);
        Assert.NotNull(repeat.Headers.ETag);
        Assert.Single(_api.Repository.All);
    }

    [Fact]
    public async Task A_quoted_key_as_the_draft_writes_it_is_the_same_key()
    {
        await PostAsync("/api/recipes", Soup, Key);
        var quoted = await PostAsync("/api/recipes", Soup, $"\"{Key}\"");

        Assert.Equal(HttpStatusCode.Created, quoted.StatusCode);
        Assert.True(IsReplayed(quoted));
        Assert.Single(_api.Repository.All);
    }

    [Theory]
    [InlineData("/api/recipes", Soup, """{"title":"Stew"}""")]
    [InlineData("/api/recipes/import", ImportBody, """[{"title":"Other"}]""")]
    public async Task The_same_key_with_another_body_is_422_and_saves_nothing_more(string url, string body, string otherBody)
    {
        await PostAsync(url, body, Key);
        var countAfterFirst = _api.Repository.All.Count;

        var other = await PostAsync(url, otherBody, Key);

        await AssertError(other, HttpStatusCode.UnprocessableEntity,
            "This Idempotency-Key was already used for a different request. Send a new key for a new request.");
        Assert.Equal(countAfterFirst, _api.Repository.All.Count);
    }

    [Fact]
    public async Task Without_a_key_every_create_saves_a_new_recipe_as_before()
    {
        var first = await PostAsync("/api/recipes", Soup);
        var second = await PostAsync("/api/recipes", Soup);

        Assert.Equal(HttpStatusCode.Created, first.StatusCode);
        Assert.Equal(HttpStatusCode.Created, second.StatusCode);
        Assert.False(IsReplayed(first));
        Assert.False(IsReplayed(second));
        Assert.Equal(2, _api.Repository.All.Count);
        Assert.Empty(_api.IdempotencyStore.All);
        Assert.Equal(2, _api.Repository.UpsertCount);
    }

    [Fact]
    public async Task Without_a_key_every_import_saves_new_recipes_as_before()
    {
        await PostAsync("/api/recipes/import", ImportBody);
        await PostAsync("/api/recipes/import", ImportBody);

        Assert.Equal(4, _api.Repository.All.Count);
        Assert.Empty(_api.IdempotencyStore.All);
    }

    [Fact]
    public async Task A_repeated_import_saves_once_and_replays_the_same_recipes()
    {
        var first = await PostAsync("/api/recipes/import", ImportBody, Key);
        var repeat = await PostAsync("/api/recipes/import", ImportBody, Key);

        Assert.Equal(HttpStatusCode.Created, first.StatusCode);
        Assert.Equal(HttpStatusCode.Created, repeat.StatusCode);
        Assert.True(IsReplayed(repeat));
        var a = await first.Content.ReadFromJsonAsync<JsonElement>();
        var b = await repeat.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["importedCount", "recipes", "etags"], b.EnumerateObject().Select(p => p.Name));
        Assert.Equal(2, b.GetProperty("importedCount").GetInt32());
        Assert.Equal(
            a.GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("id").GetString()),
            b.GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("id").GetString()));
        Assert.Equal(2, _api.Repository.All.Count);
    }

    [Fact]
    public async Task The_same_key_on_create_and_on_import_are_two_keys()
    {
        await PostAsync("/api/recipes", Soup, Key);
        var import = await PostAsync("/api/recipes/import", ImportBody, Key);

        Assert.Equal(HttpStatusCode.Created, import.StatusCode);
        Assert.False(IsReplayed(import));
        Assert.Equal(3, _api.Repository.All.Count);
    }

    [Fact]
    public async Task An_invalid_keyed_create_is_400_and_the_fixed_body_can_reuse_the_key()
    {
        var invalid = await PostAsync("/api/recipes", """{"title":"  "}""", Key);
        var fixedBody = await PostAsync("/api/recipes", Soup, Key);

        await AssertError(invalid, HttpStatusCode.BadRequest, "Recipe title is required.");
        Assert.Equal(HttpStatusCode.Created, fixedBody.StatusCode);
        Assert.False(IsReplayed(fixedBody));
        Assert.Single(_api.Repository.All);
    }

    [Fact]
    public async Task Key_records_never_appear_in_the_recipe_list()
    {
        await PostAsync("/api/recipes", Soup, Key);

        var list = await (await _api.Client.GetAsync("/api/recipes")).Content.ReadFromJsonAsync<JsonElement>();

        var ids = list.GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("id").GetString()).ToList();
        Assert.Single(ids);
        Assert.DoesNotContain(ids, id => id!.StartsWith("idem-", StringComparison.Ordinal));
    }
}
