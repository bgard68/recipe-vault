using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Brotli and gzip for JSON responses when the caller asks (see CompressionSetup), and the rate
/// limiter's 429 and the health probe unchanged by it. The test client does not decompress, so
/// each test sees the bytes on the wire.
/// </summary>
public sealed class ResponseCompressionTests
{
    private static async Task CreateRecipesAsync(TestApi api, int count)
    {
        for (var i = 0; i < count; i++)
        {
            using var content = new StringContent(
                $$"""{"title":"Recipe {{i}}","description":"Flour, water and salt, mixed and baked."}""",
                Encoding.UTF8,
                "application/json");
            var created = await api.Client.PostAsync(new Uri("/api/recipes", UriKind.Relative), content);
            Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        }
    }

    private static async Task<HttpResponseMessage> GetAsync(TestApi api, string path, params string[] encodings)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        foreach (var encoding in encodings)
        {
            request.Headers.AcceptEncoding.Add(new StringWithQualityHeaderValue(encoding));
        }

        return await api.Client.SendAsync(request);
    }

    private static async Task<JsonElement> DecodeAsync(HttpResponseMessage response)
    {
        var bytes = await response.Content.ReadAsByteArrayAsync();
        using var raw = new MemoryStream(bytes);
        using Stream decoded = Assert.Single(response.Content.Headers.ContentEncoding) switch
        {
            "br" => new BrotliStream(raw, CompressionMode.Decompress),
            "gzip" => new GZipStream(raw, CompressionMode.Decompress),
            var other => throw new InvalidOperationException($"Unexpected Content-Encoding {other}"),
        };
        return await JsonSerializer.DeserializeAsync<JsonElement>(decoded);
    }

    [Theory]
    [InlineData("br")]
    [InlineData("gzip")]
    public async Task A_recipe_list_is_compressed_when_the_caller_accepts_it(string encoding)
    {
        using var api = TestApi.LocalDev();
        await CreateRecipesAsync(api, 5);

        var response = await GetAsync(api, "/api/recipes", encoding);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal([encoding], response.Content.Headers.ContentEncoding);
        Assert.Contains("Accept-Encoding", response.Headers.Vary);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        var body = await DecodeAsync(response);
        Assert.Equal(5, Recipes(body).GetArrayLength());
    }

    [Fact]
    public async Task Brotli_is_preferred_when_both_are_accepted()
    {
        using var api = TestApi.LocalDev();
        await CreateRecipesAsync(api, 1);

        var response = await GetAsync(api, "/api/recipes", "gzip", "br");

        Assert.Equal(["br"], response.Content.Headers.ContentEncoding);
    }

    [Fact]
    public async Task Without_accept_encoding_the_list_is_sent_as_plain_json()
    {
        using var api = TestApi.LocalDev();
        await CreateRecipesAsync(api, 2);

        var response = await GetAsync(api, "/api/recipes");

        Assert.Empty(response.Content.Headers.ContentEncoding);
        var body = JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());
        Assert.Equal(2, Recipes(body).GetArrayLength());
    }

    [Fact]
    public async Task The_health_probe_is_unchanged_apart_from_the_encoding()
    {
        using var api = TestApi.LocalDev();

        var response = await GetAsync(api, "/api/health", "gzip");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("ok", (await DecodeAsync(response)).GetProperty("status").GetString());
    }

    [Fact]
    public async Task A_429_still_has_its_status_retry_after_and_error_body()
    {
        using var api = TestApi.LocalDev(("RateLimiting:PermitsPerMinute", "1"));
        Assert.Equal(HttpStatusCode.OK, (await GetAsync(api, "/api/health", "gzip")).StatusCode);

        var rejected = await GetAsync(api, "/api/health", "gzip");

        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);
        Assert.True(int.Parse(Assert.Single(rejected.Headers.GetValues("Retry-After")), System.Globalization.CultureInfo.InvariantCulture) > 0);
        Assert.Equal("no-store", rejected.Headers.CacheControl?.ToString());
        Assert.Equal(RateLimitingSetup.TooManyRequestsMessage, (await DecodeAsync(rejected)).GetProperty("error").GetString());
    }

    private static JsonElement Recipes(JsonElement body) => body.GetProperty("recipes");
}
