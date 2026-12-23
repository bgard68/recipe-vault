using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using RecipeVault.WebApi.Http;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// PUT, GET and DELETE /api/recipes/{id}/photo: the user's own picture of a recipe, what is refused,
/// where a picture never appears, and that it goes with its recipe.
/// </summary>
public sealed class PhotoEndpointTests : IDisposable
{
    private const string Me = "local-dev-user";
    private const string PhotoUrl = "/api/recipes/r-1/photo";
    private const string Invalid = "This is not a JPEG picture that can be used.";
    private const string TooLarge = "Request body is larger than 100000 bytes.";
    private const string NoPhoto = "This recipe has no photo.";

    private static readonly JpegPhoto Canvas = TestJpeg.Parse(TestJpeg.Canvas);

    private readonly TestApi _api = TestApi.LocalDev(("Sharing:ReportEmail", SharingApi.ReportEmail));

    public PhotoEndpointTests() => _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1"));

    public void Dispose() => _api.Dispose();

    private static ByteArrayContent Jpeg(byte[] bytes, string? contentType = "image/jpeg")
    {
        var content = new ByteArrayContent(bytes);
        content.Headers.ContentType = contentType is null ? null : MediaTypeHeaderValue.Parse(contentType);
        return content;
    }

    private Task<HttpResponseMessage> Put(byte[] bytes, string? contentType = "image/jpeg", string url = PhotoUrl) =>
        _api.Client.PutAsync(url, Jpeg(bytes, contentType));

    private async Task SaveAsync(byte[] bytes, string id = "r-1") =>
        Assert.Equal(HttpStatusCode.OK, (await Put(bytes, url: $"/api/recipes/{id}/photo")).StatusCode);

    private Recipe Stored(string id = "r-1") => _api.Repository.All.Single(r => r.Id == id);

    private static async Task AssertError(HttpResponseMessage response, HttpStatusCode status, string message)
    {
        Assert.Equal(status, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(message, body.GetProperty("error").GetString());
    }

    private void AssertNothingSaved()
    {
        Assert.Empty(_api.PhotoStore.Keys);
        Assert.Null(Stored().Photo);
    }

    /// <summary>The recipe as the API gives it, with the ETag that its next conditional update needs.</summary>
    private async Task<JsonElement> AssertIsTheRecipe(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadAsStringAsync();
        var read = await _api.Client.GetAsync("/api/recipes/r-1");
        Assert.Equal(await read.Content.ReadAsStringAsync(), body);
        Assert.Equal(read.Headers.ETag, response.Headers.ETag);
        Assert.NotNull(response.Headers.ETag);
        return JsonDocument.Parse(body).RootElement;
    }

    [Fact]
    public async Task Saving_answers_with_the_recipe_and_loading_with_the_clean_picture()
    {
        var recipe = await AssertIsTheRecipe(await Put(TestJpeg.Canvas));
        Assert.Equal(Canvas.Hash, recipe.GetProperty("photo").GetString());

        var response = await _api.Client.GetAsync(PhotoUrl);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("image/jpeg", response.Content.Headers.ContentType?.ToString());
        Assert.Equal($"\"{Canvas.Hash}\"", response.Headers.ETag?.ToString());
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        Assert.Equal("nosniff", Assert.Single(response.Headers.GetValues("X-Content-Type-Options")));
        Assert.Equal(Canvas.Bytes.ToArray(), await response.Content.ReadAsByteArrayAsync());
    }

    [Fact]
    public async Task Saving_again_replaces_and_the_same_picture_again_changes_nothing()
    {
        await SaveAsync(TestJpeg.Canvas);
        var second = await Put(TestJpeg.Progressive);
        var third = await Put(TestJpeg.Progressive);

        Assert.NotEqual(Canvas.Hash, Stored().Photo);
        Assert.Equal(second.Headers.ETag, third.Headers.ETag);
        Assert.Equal(await second.Content.ReadAsStringAsync(), await third.Content.ReadAsStringAsync());
        Assert.Equal([(Me, "r-1")], _api.PhotoStore.Keys);
    }

    [Fact]
    public async Task Removing_answers_with_the_recipe_also_when_there_is_no_picture()
    {
        await SaveAsync(TestJpeg.Canvas);

        for (var i = 0; i < 2; i++)
        {
            var recipe = await AssertIsTheRecipe(await _api.Client.DeleteAsync(PhotoUrl));
            Assert.False(recipe.TryGetProperty("photo", out var photo) && photo.ValueKind != JsonValueKind.Null);
        }

        AssertNothingSaved();
        await AssertError(await _api.Client.GetAsync(PhotoUrl), HttpStatusCode.NotFound, NoPhoto);
    }

    public static TheoryData<string, string> NotPictures => new()
    {
        { "HTML", "<html><script>alert(1)</script></html>" },
        { "SVG", "<svg xmlns=\"http://www.w3.org/2000/svg\" onload=\"alert(1)\"/>" },
        { "PNG", "\u0089PNG\r\n\u001a\n\0\0\0\rIHDR" },
        { "nothing", "" },
        { "JSON", "{\"photo\":\"0123456789abcdef\"}" },
    };

    [Theory]
    [MemberData(nameof(NotPictures))]
    public async Task Something_else_sent_as_a_jpeg_is_400(string name, string content)
    {
        Assert.NotEmpty(name);

        await AssertError(await Put(Encoding.Latin1.GetBytes(content)), HttpStatusCode.BadRequest, Invalid);
        AssertNothingSaved();
    }

    [Fact]
    public async Task A_truncated_picture_and_one_of_more_than_960_pixels_are_400()
    {
        await AssertError(await Put(TestJpeg.Canvas[..^2]), HttpStatusCode.BadRequest, Invalid);
        await AssertError(
            await Put(TestJpeg.Make(width: 961)), HttpStatusCode.BadRequest, "The picture is larger than 960 pixels on a side.");
        AssertNothingSaved();
    }

    [Fact]
    public async Task What_hides_behind_the_picture_is_not_served()
    {
        await SaveAsync(TestJpeg.Join(TestJpeg.Progressive, Encoding.UTF8.GetBytes("<script>alert(1)</script>")));

        var served = Encoding.Latin1.GetString(await _api.Client.GetByteArrayAsync(PhotoUrl));

        Assert.DoesNotContain("script", served, StringComparison.Ordinal);
        Assert.DoesNotContain("HOME-ADDRESS", served, StringComparison.Ordinal);
    }

    /// <summary>A body of 100,001 bytes with the length it declares, or none.</summary>
    private sealed class DeclaredContent : HttpContent
    {
        private readonly long? _declared;

        public DeclaredContent(long? declared)
        {
            _declared = declared;
            Headers.ContentType = new MediaTypeHeaderValue("image/jpeg");
        }

        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
            stream.WriteAsync(new byte[100_001]).AsTask();

        protected override bool TryComputeLength(out long length)
        {
            length = _declared ?? 0;
            return _declared is not null;
        }
    }

    [Fact]
    public async Task A_body_over_the_limit_is_413_whatever_length_it_declares()
    {
        foreach (var declared in new long?[] { 100_001, null, 10, 10_000_000 })
        {
            using var content = new DeclaredContent(declared);

            var response = await _api.Client.PutAsync(PhotoUrl, content);

            await AssertError(response, HttpStatusCode.RequestEntityTooLarge, TooLarge);
        }

        AssertNothingSaved();
    }

    /// <summary>A body without end that counts what was read of it.</summary>
    private sealed class EndlessStream : MemoryStream
    {
        public long BytesRead { get; private set; }

        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            BytesRead += buffer.Length;
            return ValueTask.FromResult(buffer.Length);
        }
    }

    /// <summary>One byte more than the limit proves that a body is too large; a declared length already does.</summary>
    [Theory]
    [InlineData(null, 100_001)]
    [InlineData(10L, 100_001)]
    [InlineData(100_001L, 0)]
    public async Task No_more_than_the_limit_is_read_of_a_body(long? declared, long expected)
    {
        using var body = new EndlessStream();
        var context = new DefaultHttpContext();
        context.Request.Body = body;
        context.Request.ContentLength = declared;

        Assert.True(await BoundedBodyReader.ReadAsync(
            context.Request, JpegPhoto.MaxBytes, _ => false, () => true, CancellationToken.None));

        Assert.Equal(expected, body.BytesRead);
    }

    [Fact]
    public async Task A_picture_of_exactly_the_limit_is_saved()
    {
        var rest = TestJpeg.Make(scanBytes: 1).Length - 1;
        var largest = TestJpeg.Make(960, 960, scanBytes: 100_000 - rest);

        await SaveAsync(largest);

        Assert.Equal(largest, await _api.Client.GetByteArrayAsync(PhotoUrl));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("image/png")]
    [InlineData("image/jpg")]
    [InlineData("image/*")]
    [InlineData("application/json")]
    [InlineData("application/octet-stream")]
    [InlineData("multipart/form-data; boundary=x")]
    public async Task Another_content_type_is_415(string? contentType)
    {
        await AssertError(await Put(TestJpeg.Canvas, contentType), HttpStatusCode.UnsupportedMediaType, "Content-Type must be image/jpeg.");
        AssertNothingSaved();
    }

    [Theory]
    [InlineData("IMAGE/JPEG")]
    [InlineData("image/jpeg; charset=binary")]
    public async Task The_type_counts_without_case_and_parameters(string contentType) =>
        Assert.Equal(HttpStatusCode.OK, (await Put(TestJpeg.Canvas, contentType)).StatusCode);

    [Fact]
    public async Task A_recipe_that_does_not_exist_is_404_and_not_created()
    {
        const string Url = "/api/recipes/nope/photo";

        await AssertError(await Put(TestJpeg.Canvas, url: Url), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertError(await _api.Client.DeleteAsync(Url), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertError(await _api.Client.GetAsync(Url), HttpStatusCode.NotFound, NoPhoto);
        await AssertError(await _api.Client.GetAsync(PhotoUrl), HttpStatusCode.NotFound, NoPhoto);
        Assert.Equal("r-1", Assert.Single(_api.Repository.All).Id);
        Assert.Empty(_api.PhotoStore.Keys);
    }

    [Fact]
    public async Task Another_users_picture_cannot_be_loaded_replaced_or_removed()
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntra(tenant);
        api.Repository.Add(InMemoryRecipeRepository.Sample("owner", "r-1"));
        async Task<HttpResponseMessage> SendAs(string? user, HttpMethod method)
        {
            var request = new HttpRequestMessage(method, PhotoUrl);
            if (method == HttpMethod.Put)
            {
                request.Content = Jpeg(TestJpeg.Canvas);
            }

            if (user is not null)
            {
                var token = tenant.Token(new Dictionary<string, object> { ["oid"] = user, ["name"] = "Test User" });
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            }

            return await api.Client.SendAsync(request);
        }

        Assert.Equal(HttpStatusCode.OK, (await SendAs("owner", HttpMethod.Put)).StatusCode);
        foreach (var method in new[] { HttpMethod.Get, HttpMethod.Put, HttpMethod.Delete })
        {
            Assert.Equal(HttpStatusCode.NotFound, (await SendAs("somebody", method)).StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, (await SendAs(null, method)).StatusCode);
        }

        Assert.Equal(HttpStatusCode.OK, (await SendAs("owner", HttpMethod.Get)).StatusCode);
        Assert.Equal([("owner", "r-1")], api.PhotoStore.Keys);
    }

    [Fact]
    public async Task The_101st_picture_is_422()
    {
        for (var i = 0; i < 100; i++)
        {
            _api.PhotoStore.Add(Me, "other-" + i, "0123456789abcdef", [1]);
        }

        await AssertError(
            await Put(TestJpeg.Canvas),
            HttpStatusCode.UnprocessableEntity,
            "You have reached the limit of 100 photos. Remove one to add another.");
        Assert.Null(Stored().Photo);
    }

    [Fact]
    public async Task A_recipe_that_keeps_changing_is_409()
    {
        var changes = 0;
        _api.Repository.BeforeReplace = _ => _api.Repository.Add(Stored() with { Notes = "changed " + ++changes });

        var response = await Put(TestJpeg.Canvas);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal(3, changes);
        AssertNothingSaved();
    }

    [Theory]
    [InlineData("GET")]
    [InlineData("PUT")]
    [InlineData("DELETE")]
    public async Task A_store_that_is_unavailable_or_throttled_says_when_to_come_back(string method)
    {
        async Task AssertRetry(RecipeStoreFailureKind kind, TimeSpan? wait, HttpStatusCode status, string retryAfter)
        {
            _api.PhotoStore.Before = _ => Task.FromException(new RecipeStoreException(kind, wait, null, new IOException("secret detail")));
            var request = new HttpRequestMessage(new HttpMethod(method), PhotoUrl) { Content = method == "PUT" ? Jpeg(TestJpeg.Canvas) : null };
            var response = await _api.Client.SendAsync(request);
            Assert.Equal(status, response.StatusCode);
            Assert.Equal(retryAfter, Assert.Single(response.Headers.GetValues("Retry-After")));
            Assert.DoesNotContain("secret", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        }

        _api.Repository.Add(Stored() with { Photo = Canvas.Hash });

        await AssertRetry(RecipeStoreFailureKind.Unavailable, null, HttpStatusCode.ServiceUnavailable, "5");
        await AssertRetry(RecipeStoreFailureKind.Throttled, TimeSpan.FromSeconds(2), HttpStatusCode.TooManyRequests, "2");
        Assert.Empty(_api.ErrorLogs());
    }

    [Fact]
    public async Task No_body_can_set_or_clear_a_picture()
    {
        await SaveAsync(TestJpeg.Canvas);

        foreach (var photo in new[] { "\"0123456789abcdef\"", "null", "\"\"", "{\"a\":1}" })
        {
            var body = $$"""{"title":"Sent","photo":{{photo}}}""";
            var update = await _api.Client.PutAsync("/api/recipes/r-1", new StringContent(body, Encoding.UTF8, "application/json"));
            Assert.Equal(HttpStatusCode.OK, update.StatusCode);
            Assert.Equal(("Sent", Canvas.Hash), (Stored().Title, Stored().Photo));

            var create = await _api.Client.PostAsync("/api/recipes", new StringContent(body, Encoding.UTF8, "application/json"));
            Assert.Equal(HttpStatusCode.Created, create.StatusCode);
            var import = await _api.Client.PostAsync("/api/recipes/import", new StringContent($"[{body}]", Encoding.UTF8, "application/json"));
            Assert.Equal(HttpStatusCode.Created, import.StatusCode);
        }

        Assert.All(_api.Repository.All.Where(r => r.Id != "r-1"), r => Assert.Null(r.Photo));
        Assert.Equal(9, _api.Repository.All.Count);
        Assert.Equal(HttpStatusCode.OK, (await _api.Client.GetAsync(PhotoUrl)).StatusCode);
    }

    [Fact]
    public async Task A_list_names_the_picture_and_never_holds_or_reads_it()
    {
        await SaveAsync(TestJpeg.Canvas);
        var reads = _api.PhotoStore.Calls;

        foreach (var url in new[] { "/api/recipes", "/api/recipes?limit=10" })
        {
            var list = await _api.Client.GetStringAsync(url);
            Assert.Contains($"\"photo\":\"{Canvas.Hash}\"", list, StringComparison.Ordinal);
            Assert.DoesNotContain(Convert.ToBase64String(Canvas.Bytes.Span[..60]), list, StringComparison.Ordinal);
        }

        Assert.Equal(reads, _api.PhotoStore.Calls);
    }

    /// <summary>The owner's choice: somebody with the link does not see the picture, nor that there is one.</summary>
    [Fact]
    public async Task A_shared_recipe_shows_neither_the_picture_nor_that_there_is_one()
    {
        var token = await SharingApi.TurnOn(_api);
        var without = await (await SharingApi.Open(_api, token)).Content.ReadAsStringAsync();
        await SaveAsync(TestJpeg.Canvas);
        var reads = _api.PhotoStore.Calls;

        var with = await (await SharingApi.Open(_api, token)).Content.ReadAsStringAsync();

        Assert.Equal(without, with);
        Assert.Contains("Toast", with, StringComparison.Ordinal);
        Assert.Equal(reads, _api.PhotoStore.Calls);
    }

    [Theory]
    [InlineData("/api/recipes/seed-1")]
    [InlineData("/api/me/data?parts=recipes")]
    [InlineData("samples")]
    public async Task A_recipe_that_goes_takes_its_picture_also_when_the_first_request_failed(string way)
    {
        _api.Samples.Originals = [InMemoryRecipeRepository.Sample(string.Empty, "seed-1", "Sample")];
        await _api.Client.GetAsync("/api/recipes");
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "seed-1", "Sample"));
        await SaveAsync(TestJpeg.Canvas, "seed-1");
        _api.Client.DefaultRequestHeaders.Add("X-Confirm-Delete-All", "delete-chosen-data");
        Task<HttpResponseMessage> Remove() => way == "samples"
            ? _api.Client.PostAsJsonAsync("/api/recipes/samples/restore", new { mode = "reset" })
            : _api.Client.DeleteAsync(way);

        _api.PhotoStore.Before = _ => Task.FromException(new RecipeStoreException(RecipeStoreFailureKind.Unavailable, null, null, new IOException()));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Remove()).StatusCode);
        Assert.Equal([(Me, "seed-1")], _api.PhotoStore.Keys);

        _api.PhotoStore.Before = null;
        await Remove();
        Assert.Empty(_api.PhotoStore.Keys);
        Assert.DoesNotContain(_api.Repository.All, r => r.Photo is not null);
    }

    /// <summary>The whole way over the app's own stores: a picture outlives a restart and goes with its recipe.</summary>
    [Fact]
    public async Task Over_the_local_file_store_a_picture_outlives_a_restart_and_goes_with_its_recipe()
    {
        var directory = Path.Combine(Path.GetTempPath(), "rv-api-photos-" + Guid.NewGuid().ToString("N"));
        var file = Path.Combine(directory, "recipes.json");
        try
        {
            string url;
            using (var api = TestApi.LocalDevOverLocalFile(file))
            {
                var created = await (await api.Client.PostAsJsonAsync("/api/recipes", new { title = "Soup" })).Content.ReadFromJsonAsync<JsonElement>();
                url = $"/api/recipes/{created.GetProperty("id").GetString()}";
                Assert.Equal(HttpStatusCode.OK, (await api.Client.PutAsync(url + "/photo", Jpeg(TestJpeg.Canvas))).StatusCode);
            }

            using var restarted = TestApi.LocalDevOverLocalFile(file);
            Assert.Equal(Canvas.Bytes.ToArray(), await restarted.Client.GetByteArrayAsync(url + "/photo"));
            Assert.Equal(HttpStatusCode.OK, (await restarted.Client.DeleteAsync(url)).StatusCode);
            Assert.Equal("[]", (await File.ReadAllTextAsync(file + ".photos.json")).Trim());
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }
}
