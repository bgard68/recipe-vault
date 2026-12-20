using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Infrastructure;
using RecipeVault.Tests;
using RecipeVault.WebApi.Http;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// RFC 9110 conditional requests on a single recipe: every single-recipe response carries a strong
/// ETag, and PUT and DELETE honour an optional If-Match (one conditional write, 412 with the
/// current ETag on a mismatch). Without If-Match the old unconditional behaviour is unchanged.
/// </summary>
public sealed class ConditionalRequestTests : IDisposable
{
    private const string Me = "local-dev-user";
    private const string StaleTag = "\"0000000000000000000000000000000000000000000000000000000000000000\"";
    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    private string Seed(string id = "r-1", string title = "Toast")
    {
        var recipe = InMemoryRecipeRepository.Sample(Me, id, title);
        _api.Repository.Add(recipe);
        return RecipeContentVersion.Of(recipe);
    }

    private Task<HttpResponseMessage> SendAsync(HttpMethod method, string url, string? json = null, string? ifMatch = null)
    {
        var request = new HttpRequestMessage(method, url);
        if (json is not null)
        {
            request.Content = new StringContent(json, Encoding.UTF8, "application/json");
        }

        if (ifMatch is not null)
        {
            // Without validation, so a malformed value reaches the server exactly as written.
            Assert.True(request.Headers.TryAddWithoutValidation("If-Match", ifMatch));
        }

        return _api.Client.SendAsync(request);
    }

    private static string? ETagOf(HttpResponseMessage response) =>
        response.Headers.TryGetValues("ETag", out var values) ? values.Single() : null;

    private static async Task<string> ErrorOf(HttpResponseMessage response)
    {
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        return body.GetProperty("error").GetString()!;
    }

    private string StoredTitle(string id = "r-1") => _api.Repository.All.Single(r => r.UserId == Me && r.Id == id).Title;

    [Fact]
    public async Task Get_returns_the_stored_version_as_a_strong_etag()
    {
        var version = Seed();

        var response = await _api.Client.GetAsync("/api/recipes/r-1");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(version, ETagOf(response));
        Assert.Matches("^\"[0-9A-F]{64}\"$", ETagOf(response));
    }

    [Fact]
    public async Task A_missing_recipe_has_no_etag()
    {
        var response = await _api.Client.GetAsync("/api/recipes/missing");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Null(ETagOf(response));
    }

    [Fact]
    public async Task Create_returns_the_new_recipes_etag()
    {
        var response = await SendAsync(HttpMethod.Post, "/api/recipes", """{ "title": "Soup" }""");

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var stored = Assert.Single(_api.Repository.All);
        Assert.Equal(RecipeContentVersion.Of(stored), ETagOf(response));
    }

    [Fact]
    public async Task An_unconditional_update_still_works_and_returns_the_new_etag()
    {
        var before = Seed();

        var response = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "title": "Renamed" }""");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("Renamed", StoredTitle());
        var etag = ETagOf(response);
        Assert.NotEqual(before, etag);
        Assert.Equal(RecipeContentVersion.Of(_api.Repository.All.Single()), etag);
    }

    [Fact]
    public async Task A_matching_if_match_updates_and_returns_a_new_etag()
    {
        var version = Seed();

        var response = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "title": "Renamed" }""", ifMatch: version);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("Renamed", StoredTitle());
        var etag = ETagOf(response);
        Assert.NotNull(etag);
        Assert.NotEqual(version, etag);
        Assert.Equal(RecipeContentVersion.Of(_api.Repository.All.Single()), etag);

        // The new ETag is good for the next conditional write; the old one no longer is.
        var next = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "title": "Again" }""", ifMatch: etag);
        Assert.Equal(HttpStatusCode.OK, next.StatusCode);
        var stale = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "title": "Lost" }""", ifMatch: version);
        Assert.Equal(HttpStatusCode.PreconditionFailed, stale.StatusCode);
        Assert.Equal("Again", StoredTitle());
    }

    [Fact]
    public async Task A_stale_if_match_on_put_is_412_with_the_current_etag_and_changes_nothing()
    {
        var current = Seed();

        var response = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "title": "Mine" }""", ifMatch: StaleTag);

        Assert.Equal(HttpStatusCode.PreconditionFailed, response.StatusCode);
        Assert.Equal(current, ETagOf(response));
        Assert.Equal("This recipe was changed since you loaded it. Reload it and try again.", await ErrorOf(response));
        Assert.Equal("Toast", StoredTitle());
        Assert.Equal(0, _api.Repository.ReplaceCount);
    }

    [Fact]
    public async Task A_weak_if_match_never_matches_because_if_match_compares_strongly()
    {
        var current = Seed();

        var response = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "title": "Mine" }""", ifMatch: "W/" + current);

        Assert.Equal(HttpStatusCode.PreconditionFailed, response.StatusCode);
        Assert.Equal(current, ETagOf(response));
        Assert.Equal("Toast", StoredTitle());
    }

    [Fact]
    public async Task A_stale_if_match_wins_over_an_invalid_body_as_rfc_9110_orders_them()
    {
        Seed();

        var response = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "title": " " }""", ifMatch: StaleTag);

        Assert.Equal(HttpStatusCode.PreconditionFailed, response.StatusCode);
    }

    [Fact]
    public async Task A_change_between_the_check_and_the_write_is_412_not_a_silent_retry()
    {
        var version = Seed();
        _api.Repository.BeforeReplace = r => _api.Repository.Add(r with { Title = "Theirs", UpdatedAt = "2030-01-01T00:00:00.000Z" });

        var response = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "title": "Mine" }""", ifMatch: version);

        Assert.Equal(HttpStatusCode.PreconditionFailed, response.StatusCode);
        Assert.Equal(1, _api.Repository.ReplaceCount);
        Assert.Equal("Theirs", StoredTitle());
        Assert.Equal(RecipeContentVersion.Of(_api.Repository.All.Single()), ETagOf(response));
    }

    [Fact]
    public async Task If_match_on_a_missing_recipe_is_still_404()
    {
        var put = await SendAsync(HttpMethod.Put, "/api/recipes/missing", """{ "title": "T" }""", ifMatch: StaleTag);
        var delete = await SendAsync(HttpMethod.Delete, "/api/recipes/missing", ifMatch: StaleTag);

        Assert.Equal(HttpStatusCode.NotFound, put.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, delete.StatusCode);
    }

    [Fact]
    public async Task If_match_star_means_the_recipe_exists()
    {
        Seed();

        var put = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "title": "Renamed" }""", ifMatch: "*");
        Assert.Equal(HttpStatusCode.OK, put.StatusCode);
        Assert.Equal("Renamed", StoredTitle());

        var missing = await SendAsync(HttpMethod.Put, "/api/recipes/missing", """{ "title": "T" }""", ifMatch: "*");
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);

        var delete = await SendAsync(HttpMethod.Delete, "/api/recipes/r-1", ifMatch: "*");
        Assert.Equal(HttpStatusCode.OK, delete.StatusCode);
        Assert.Empty(_api.Repository.All);
    }

    [Fact]
    public async Task A_stale_if_match_on_delete_is_412_with_the_current_etag_and_deletes_nothing()
    {
        var current = Seed();

        var response = await SendAsync(HttpMethod.Delete, "/api/recipes/r-1", ifMatch: StaleTag);

        Assert.Equal(HttpStatusCode.PreconditionFailed, response.StatusCode);
        Assert.Equal(current, ETagOf(response));
        Assert.Equal("This recipe was changed since you loaded it. Reload it and try again.", await ErrorOf(response));
        Assert.Equal("Toast", StoredTitle());
        Assert.Equal(0, _api.Repository.DeleteIfMatchCount);
    }

    [Fact]
    public async Task A_change_between_the_check_and_the_delete_is_412_with_the_new_etag()
    {
        var version = Seed();
        _api.Repository.BeforeDelete = (userId, id) => _api.Repository.Add(
            InMemoryRecipeRepository.Sample(userId, id, "Theirs", updatedAt: "2030-01-01T00:00:00.000Z"));

        var response = await SendAsync(HttpMethod.Delete, "/api/recipes/r-1", ifMatch: version);

        Assert.Equal(HttpStatusCode.PreconditionFailed, response.StatusCode);
        Assert.Equal(1, _api.Repository.DeleteIfMatchCount);
        Assert.Equal("Theirs", StoredTitle());
        Assert.Equal(RecipeContentVersion.Of(_api.Repository.All.Single()), ETagOf(response));
    }

    [Fact]
    public async Task A_matching_if_match_on_delete_deletes()
    {
        var version = Seed();

        var response = await SendAsync(HttpMethod.Delete, "/api/recipes/r-1", ifMatch: version);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Empty(_api.Repository.All);
    }

    public static TheoryData<string> MalformedIfMatch() => new()
    {
        "abc",
        "\"unterminated",
        "unopened\"",
        "\"a\", \"b\"",
        "\"a\" \"b\"",
        "\"with space\"",
        "\"with\"quote\"",
        "W/abc",
        "**",
        "\"caf\u00e9\"",
        "\"" + new string('a', EntityTag.MaxLength) + "\"",
    };

    [Theory]
    [MemberData(nameof(MalformedIfMatch))]
    public async Task A_malformed_if_match_is_400_and_changes_nothing(string ifMatch)
    {
        Seed();

        var put = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "title": "Mine" }""", ifMatch);
        var delete = await SendAsync(HttpMethod.Delete, "/api/recipes/r-1", ifMatch: ifMatch);

        Assert.Equal(HttpStatusCode.BadRequest, put.StatusCode);
        Assert.Equal("If-Match must be one quoted entity tag or *.", await ErrorOf(put));
        Assert.Equal(HttpStatusCode.BadRequest, delete.StatusCode);
        Assert.Equal("If-Match must be one quoted entity tag or *.", await ErrorOf(delete));
        Assert.Equal("Toast", StoredTitle());
    }

    [Fact]
    public async Task Two_if_match_headers_are_400()
    {
        var version = Seed();
        var request = new HttpRequestMessage(HttpMethod.Delete, "/api/recipes/r-1");
        Assert.True(request.Headers.TryAddWithoutValidation("If-Match", version));
        Assert.True(request.Headers.TryAddWithoutValidation("If-Match", version));

        var response = await _api.Client.SendAsync(request);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Single(_api.Repository.All);
    }

    // The kind is passed by name: IfMatchKind is internal, and a public test cannot take it.
    [Theory]
    [InlineData("\"abc\"", nameof(IfMatchKind.Tag), "\"abc\"")]
    [InlineData("  \"abc\"\t", nameof(IfMatchKind.Tag), "\"abc\"")]
    [InlineData("\"\"", nameof(IfMatchKind.Tag), "\"\"")]
    [InlineData("W/\"abc\"", nameof(IfMatchKind.Tag), "W/\"abc\"")]
    [InlineData("\"!#~\"", nameof(IfMatchKind.Tag), "\"!#~\"")]
    [InlineData("*", nameof(IfMatchKind.Any), null)]
    [InlineData("", nameof(IfMatchKind.Malformed), null)]
    [InlineData("\"a\r\nb\"", nameof(IfMatchKind.Malformed), null)]
    // RFC 9110's weak prefix is case-sensitive. Tested here rather than over HTTP because
    // HttpClient rewrites a lower-case "w/" to "W/" before sending it.
    [InlineData("w/\"abc\"", nameof(IfMatchKind.Malformed), null)]
    public void If_match_is_parsed_strictly(string value, string kind, string? tag) =>
        Assert.Equal(new IfMatch(Enum.Parse<IfMatchKind>(kind), tag), EntityTag.ParseIfMatch(value));

    [Fact]
    public void No_if_match_is_absent_and_the_length_limit_is_inclusive()
    {
        Assert.Equal(IfMatchKind.Absent, EntityTag.ParseIfMatch(default).Kind);
        var longest = "\"" + new string('a', EntityTag.MaxLength - 2) + "\"";
        Assert.Equal(IfMatchKind.Tag, EntityTag.ParseIfMatch(longest).Kind);
    }
}
