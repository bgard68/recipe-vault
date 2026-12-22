using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Tests;
using RecipeVault.WebApi.Http;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// JSON whose strings are not text (half of a surrogate pair, or bytes that are not UTF-8) parses,
/// and used to fail as a 500 when the string was read. It is the same 400 as any malformed body,
/// on every endpoint that reads one, whether it is in a value or a property name.
/// </summary>
public sealed class InvalidTextBodyTests : IDisposable
{
    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    private async Task AssertRefusedAsync(HttpMethod method, string url, byte[] body)
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample("local-dev-user", "r-1"));
        using var request = new HttpRequestMessage(method, url) { Content = new ByteArrayContent(body) };
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");

        var response = await _api.Client.SendAsync(request);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var error = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], error.EnumerateObject().Select(p => p.Name));
        Assert.Equal(JsonBodyReader.InvalidJsonMessage, error.GetProperty("error").GetString());
        Assert.Equal("Toast", Assert.Single(_api.Repository.All).Title);
        Assert.Empty(_api.ErrorLogs());
    }

    [Theory]
    [InlineData("POST", "/api/recipes", """{"title":"\ud83c"}""")]
    [InlineData("POST", "/api/recipes", """{"title":"\udf55 low half first"}""")]
    [InlineData("POST", "/api/recipes", """{"title":"T","tags":["ok","\ud83c"]}""")]
    [InlineData("POST", "/api/recipes", """{"title":"T","ingredients":[{"item":"\ud83c"}]}""")]
    [InlineData("POST", "/api/recipes", """{"title":"T","prepTime":"\ud83c"}""")]
    [InlineData("POST", "/api/recipes", """{"title":"T","not a field":{"deep":["\ud83c"]}}""")]
    [InlineData("POST", "/api/recipes", """{"\ud83c":1,"title":"T"}""")]
    [InlineData("PUT", "/api/recipes/r-1", """{"title":"\ud83c"}""")]
    [InlineData("PUT", "/api/recipes/r-1", """{"title":"T","\ud83c":1}""")]
    [InlineData("POST", "/api/recipes/import", """[{"title":"Good"},{"title":"\ud83c"}]""")]
    [InlineData("POST", "/api/recipes/import", """{"\ud83c":1,"recipes":[{"title":"Good"}]}""")]
    [InlineData("POST", "/api/recipes/samples/restore", """{"mode":"\ud83c"}""")]
    [InlineData("POST", "/api/recipes/samples/restore", """{"\ud83c":1,"mode":"missing"}""")]
    public async Task An_unpaired_surrogate_is_400_and_saves_nothing(string method, string url, string json) =>
        await AssertRefusedAsync(new HttpMethod(method), url, Encoding.UTF8.GetBytes(json));

    [Fact]
    public async Task Bytes_that_are_not_utf8_inside_a_string_are_400_and_save_nothing() =>
        await AssertRefusedAsync(HttpMethod.Post, "/api/recipes", [.. "{\"title\":\""u8, 0xFF, 0xFE, .. "\"}"u8]);

    [Fact]
    public async Task A_whole_surrogate_pair_escaped_or_not_is_still_accepted()
    {
        using var body = new StringContent("""{"title":"\ud83c\udf55 🍕"}""", Encoding.UTF8, "application/json");

        var response = await _api.Client.PostAsync("/api/recipes", body);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal("🍕 🍕", Assert.Single(_api.Repository.All).Title);
    }
}
