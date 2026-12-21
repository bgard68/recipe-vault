using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The list, import and samples-restore responses carry <c>etags</c>: recipe id to the exact
/// ETag header a GET of that recipe gives, so the web app can send If-Match without reading each
/// recipe again. A PUT with that value as If-Match succeeds.
/// </summary>
public sealed class ETagsInListTests : IDisposable
{
    private const string Me = "local-dev-user";

    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    private Task<HttpResponseMessage> PostAsync(string url, string json, string? key = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };
        if (key is not null)
        {
            request.Headers.Add("Idempotency-Key", key);
        }

        return _api.Client.SendAsync(request);
    }

    /// <summary>
    /// Every recipe in the body has exactly one etag, equal to its GET ETag header, and a PUT with
    /// it as If-Match succeeds.
    /// </summary>
    private async Task AssertETagsMatchGetAndAllowAnUpdate(JsonElement body)
    {
        var ids = body.GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("id").GetString()!).ToList();
        var etags = body.GetProperty("etags").EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetString()!);
        Assert.NotEmpty(ids);
        Assert.Equal(ids.Order(StringComparer.Ordinal), etags.Keys.Order(StringComparer.Ordinal));

        foreach (var id in ids)
        {
            var get = await _api.Client.GetAsync($"/api/recipes/{id}");
            Assert.Equal(HttpStatusCode.OK, get.StatusCode);
            Assert.Equal(get.Headers.ETag!.ToString(), etags[id]);
            Assert.StartsWith("\"", etags[id], StringComparison.Ordinal);
        }

        var put = new HttpRequestMessage(HttpMethod.Put, $"/api/recipes/{ids[0]}")
        {
            Content = new StringContent("{\"title\":\"Edited\"}", Encoding.UTF8, "application/json"),
        };
        put.Headers.TryAddWithoutValidation("If-Match", etags[ids[0]]);
        var updated = await _api.Client.SendAsync(put);
        Assert.Equal(HttpStatusCode.OK, updated.StatusCode);
    }

    [Fact]
    public async Task The_list_gives_each_recipe_its_get_etag()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "a", "Alpha"));
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "b", "Beta"));
        _api.Repository.Add(InMemoryRecipeRepository.Sample("someone-else", "c", "Theirs"));

        var body = await (await _api.Client.GetAsync("/api/recipes")).Content.ReadFromJsonAsync<JsonElement>();

        await AssertETagsMatchGetAndAllowAnUpdate(body);
    }

    [Fact]
    public async Task A_filtered_list_gives_etags_for_the_listed_recipes_only()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "a", "Alpha"));
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "b", "Beta"));

        var body = await (await _api.Client.GetAsync("/api/recipes?q=beta")).Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal(["b"], body.GetProperty("etags").EnumerateObject().Select(p => p.Name));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("etags-import-key-0001")]
    public async Task An_import_gives_each_saved_recipe_its_get_etag(string? key)
    {
        var response = await PostAsync("/api/recipes/import", "[{\"title\":\"A\"},{\"title\":\"B\"}]", key);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        await AssertETagsMatchGetAndAllowAnUpdate(await response.Content.ReadFromJsonAsync<JsonElement>());
    }

    [Fact]
    public async Task A_replayed_import_gives_the_current_etags()
    {
        const string key = "etags-import-key-0002";
        await PostAsync("/api/recipes/import", "[{\"title\":\"A\"},{\"title\":\"B\"}]", key);

        var replay = await PostAsync("/api/recipes/import", "[{\"title\":\"A\"},{\"title\":\"B\"}]", key);

        Assert.Equal("true", Assert.Single(replay.Headers.GetValues("Idempotent-Replayed")));
        await AssertETagsMatchGetAndAllowAnUpdate(await replay.Content.ReadFromJsonAsync<JsonElement>());
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("reset")]
    public async Task A_samples_restore_gives_each_restored_recipe_its_get_etag(string mode)
    {
        _api.Samples.Originals =
        [
            InMemoryRecipeRepository.Sample(string.Empty, "seed-a", "Sample A"),
            InMemoryRecipeRepository.Sample(string.Empty, "seed-b", "Sample B"),
        ];

        var response = await PostAsync("/api/recipes/samples/restore", $"{{\"mode\":\"{mode}\"}}");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        await AssertETagsMatchGetAndAllowAnUpdate(await response.Content.ReadFromJsonAsync<JsonElement>());
    }

    [Fact]
    public async Task An_empty_list_has_an_empty_etags_object()
    {
        var body = await (await _api.Client.GetAsync("/api/recipes")).Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal(JsonValueKind.Object, body.GetProperty("etags").ValueKind);
        Assert.Empty(body.GetProperty("etags").EnumerateObject());
    }
}
