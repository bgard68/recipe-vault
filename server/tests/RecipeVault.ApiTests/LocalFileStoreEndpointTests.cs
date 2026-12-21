using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The whole API over the real local-file store (no in-memory fake), in a temporary folder: the
/// optimistic-concurrency flow a browser runs -- create, list with etags, PUT with the listed etag,
/// a stale If-Match refused with 412 and the current ETag, delete -- with the store's own versions,
/// file writes and Idempotency-Key sidecar.
/// </summary>
public sealed class LocalFileStoreEndpointTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-api-local-file-" + Guid.NewGuid().ToString("N"));
    private readonly TestApi _api;

    public LocalFileStoreEndpointTests()
    {
        _api = TestApi.LocalDevOverLocalFile(DataFile);
    }

    private string DataFile => Path.Combine(_directory, "recipes.json");

    public void Dispose()
    {
        _api.Dispose();
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    [Fact]
    public async Task Create_list_update_with_the_listed_etag_then_a_stale_etag_is_412_then_delete()
    {
        var created = await Send(HttpMethod.Post, "/api/recipes", "{\"title\":\"Soup\"}");
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var id = (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
        var createdETag = created.Headers.ETag!.ToString();

        var listed = await (await _api.Client.GetAsync("/api/recipes")).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("local-file", listed.GetProperty("storage").GetString());
        var listedETag = listed.GetProperty("etags").GetProperty(id).GetString()!;
        Assert.Equal(createdETag, listedETag);

        var updated = await Send(HttpMethod.Put, $"/api/recipes/{id}", "{\"title\":\"Better soup\"}", ifMatch: listedETag);
        Assert.Equal(HttpStatusCode.OK, updated.StatusCode);
        var currentETag = updated.Headers.ETag!.ToString();
        Assert.NotEqual(listedETag, currentETag);

        var stale = await Send(HttpMethod.Put, $"/api/recipes/{id}", "{\"title\":\"Lost update\"}", ifMatch: listedETag);
        Assert.Equal(HttpStatusCode.PreconditionFailed, stale.StatusCode);
        Assert.Equal(currentETag, stale.Headers.ETag!.ToString());

        var staleDelete = await Send(HttpMethod.Delete, $"/api/recipes/{id}", ifMatch: listedETag);
        Assert.Equal(HttpStatusCode.PreconditionFailed, staleDelete.StatusCode);
        Assert.Equal(currentETag, staleDelete.Headers.ETag!.ToString());

        var get = await _api.Client.GetAsync($"/api/recipes/{id}");
        Assert.Equal("Better soup", (await get.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("title").GetString());
        Assert.Equal(currentETag, get.Headers.ETag!.ToString());

        var deleted = await Send(HttpMethod.Delete, $"/api/recipes/{id}", ifMatch: currentETag);
        Assert.Equal(HttpStatusCode.OK, deleted.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _api.Client.GetAsync($"/api/recipes/{id}")).StatusCode);
        Assert.DoesNotContain(id, await File.ReadAllTextAsync(DataFile));
    }

    [Fact]
    public async Task What_the_api_saves_is_in_the_file_and_survives_a_restart()
    {
        var created = await Send(HttpMethod.Post, "/api/recipes", "{\"title\":\"Kept\"}");
        var id = (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
        var etag = created.Headers.ETag!.ToString();
        _api.Dispose();

        using var restarted = TestApi.LocalDevOverLocalFile(DataFile);
        var get = await restarted.Client.GetAsync($"/api/recipes/{id}");

        Assert.Equal(HttpStatusCode.OK, get.StatusCode);
        Assert.Equal("Kept", (await get.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("title").GetString());
        Assert.Equal(etag, get.Headers.ETag!.ToString());
    }

    [Fact]
    public async Task An_import_with_an_idempotency_key_saves_once_and_its_etags_allow_an_update()
    {
        const string key = "local-file-import-key-0001";
        var first = await Send(HttpMethod.Post, "/api/recipes/import", "[{\"title\":\"A\"},{\"title\":\"B\"}]", key: key);
        var replay = await Send(HttpMethod.Post, "/api/recipes/import", "[{\"title\":\"A\"},{\"title\":\"B\"}]", key: key);

        Assert.Equal(HttpStatusCode.Created, first.StatusCode);
        Assert.Equal("true", Assert.Single(replay.Headers.GetValues("Idempotent-Replayed")));
        var body = await first.Content.ReadFromJsonAsync<JsonElement>();
        var ids = body.GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("id").GetString()!).ToList();
        var listed = await (await _api.Client.GetAsync("/api/recipes")).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(2, listed.GetProperty("recipes").EnumerateArray().Count(r => ids.Contains(r.GetProperty("id").GetString()!)));

        var etag = body.GetProperty("etags").GetProperty(ids[0]).GetString()!;
        var updated = await Send(HttpMethod.Put, $"/api/recipes/{ids[0]}", "{\"title\":\"A2\"}", ifMatch: etag);
        Assert.Equal(HttpStatusCode.OK, updated.StatusCode);
    }

    [Fact]
    public async Task A_stale_etag_from_another_tab_cannot_overwrite_a_newer_save()
    {
        var created = await Send(HttpMethod.Post, "/api/recipes", "{\"title\":\"Original\"}");
        var id = (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
        var bothTabsRead = created.Headers.ETag!.ToString();

        var firstTab = await Send(HttpMethod.Put, $"/api/recipes/{id}", "{\"title\":\"First tab\"}", ifMatch: bothTabsRead);
        var secondTab = await Send(HttpMethod.Put, $"/api/recipes/{id}", "{\"title\":\"Second tab\"}", ifMatch: bothTabsRead);

        Assert.Equal(HttpStatusCode.OK, firstTab.StatusCode);
        Assert.Equal(HttpStatusCode.PreconditionFailed, secondTab.StatusCode);
        var stored = await (await _api.Client.GetAsync($"/api/recipes/{id}")).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("First tab", stored.GetProperty("title").GetString());
    }

    private Task<HttpResponseMessage> Send(HttpMethod method, string url, string? json = null, string? ifMatch = null, string? key = null)
    {
        var request = new HttpRequestMessage(method, url);
        if (json is not null)
        {
            request.Content = new StringContent(json, Encoding.UTF8, "application/json");
        }

        if (ifMatch is not null)
        {
            request.Headers.TryAddWithoutValidation("If-Match", ifMatch);
        }

        if (key is not null)
        {
            request.Headers.Add("Idempotency-Key", key);
        }

        return _api.Client.SendAsync(request);
    }
}
