using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using RecipeVault.WebApi.Endpoints;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The paged list: <c>GET /api/recipes?limit=n[&amp;continuation=token]</c>. Without
/// <c>limit</c> the list is as it always was, plus <c>"continuationToken": null</c>.
/// </summary>
public sealed class RecipePagingEndpointTests : IDisposable
{
    private const string Me = "local-dev-user";
    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    private void AddRecipes(string userId, int count, string idPrefix = "r")
    {
        for (var i = 1; i <= count; i++)
        {
            _api.Repository.Add(InMemoryRecipeRepository.Sample(userId, $"{idPrefix}-{i:00}", $"Recipe {i}", updatedAt: $"2025-01-01T00:{i:00}:00.000Z")
                with { Category = i % 3 == 0 ? "Dinner" : "Breakfast" });
        }
    }

    private static async Task<JsonElement> OkJson(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static async Task AssertBadRequest(HttpResponseMessage response, string message)
    {
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(message, body.GetProperty("error").GetString());
    }

    private static List<string> Ids(JsonElement body) =>
        body.GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("id").GetString()!).ToList();

    /// <summary>Follows continuationToken until it is null; returns every id in order and the page count.</summary>
    private static async Task<(List<string> Ids, int Pages)> WalkAsync(HttpClient client, string firstUrl)
    {
        var ids = new List<string>();
        var url = firstUrl;
        for (var pages = 1; pages <= 100; pages++)
        {
            var body = await OkJson(await client.GetAsync(url));
            Assert.Equal(["storage", "user", "recipes", "etags", "continuationToken"], body.EnumerateObject().Select(p => p.Name));
            var page = Ids(body);
            Assert.Equal(page.Order(StringComparer.Ordinal), body.GetProperty("etags").EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
            ids.AddRange(page);
            var token = body.GetProperty("continuationToken");
            if (token.ValueKind == JsonValueKind.Null)
            {
                return (ids, pages);
            }

            url = firstUrl + "&continuation=" + Uri.EscapeDataString(token.GetString()!);
        }

        Assert.Fail("The walk did not end within 100 pages.");
        return (ids, 0);
    }

    [Fact]
    public async Task Without_limit_the_list_is_unchanged_with_a_null_continuation_token()
    {
        AddRecipes(Me, 3);

        var body = await OkJson(await _api.Client.GetAsync("/api/recipes"));

        Assert.Equal(["storage", "user", "recipes", "etags", "continuationToken"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(JsonValueKind.Null, body.GetProperty("continuationToken").ValueKind);
        Assert.Equal(["r-03", "r-02", "r-01"], Ids(body));
    }

    [Theory]
    [InlineData(1, 25)]
    [InlineData(4, 7)]
    [InlineData(25, 1)]
    [InlineData(200, 1)]
    public async Task Walking_the_pages_returns_every_recipe_exactly_once_newest_first(int limit, int expectedPages)
    {
        AddRecipes(Me, 25);
        AddRecipes("someone-else", 5, "theirs");
        var unpaged = Ids(await OkJson(await _api.Client.GetAsync("/api/recipes")));

        var (ids, pages) = await WalkAsync(_api.Client, $"/api/recipes?limit={limit}");

        Assert.Equal(25, unpaged.Count);
        Assert.Equal(unpaged, ids);
        Assert.Equal(expectedPages, pages);
    }

    [Fact]
    public async Task A_page_holds_at_most_limit_recipes_with_a_token_until_the_last()
    {
        AddRecipes(Me, 5);

        var first = await OkJson(await _api.Client.GetAsync("/api/recipes?limit=2"));

        Assert.Equal(["r-05", "r-04"], Ids(first));
        Assert.Equal(JsonValueKind.String, first.GetProperty("continuationToken").ValueKind);
        Assert.Equal(Me, first.GetProperty("user").GetProperty("userId").GetString());
        Assert.Equal("local-file", first.GetProperty("storage").GetString());
    }

    [Fact]
    public async Task Paging_works_with_the_filters()
    {
        AddRecipes(Me, 12);
        const string filter = "/api/recipes?category=Dinner&q=recipe";
        var unpaged = Ids(await OkJson(await _api.Client.GetAsync(filter)));

        var (ids, _) = await WalkAsync(_api.Client, filter + "&limit=1");

        Assert.Equal(["r-12", "r-09", "r-06", "r-03"], unpaged);
        Assert.Equal(unpaged, ids);
    }

    [Fact]
    public async Task A_token_is_refused_with_other_filters()
    {
        AddRecipes(Me, 5);
        var first = await OkJson(await _api.Client.GetAsync("/api/recipes?limit=2"));
        var token = Uri.EscapeDataString(first.GetProperty("continuationToken").GetString()!);

        await AssertBadRequest(
            await _api.Client.GetAsync($"/api/recipes?limit=2&category=Dinner&continuation={token}"),
            RecipePageService.InvalidContinuationMessage);
    }

    [Theory]
    [InlineData("")]
    [InlineData("&limit=2")]
    public async Task A_search_or_category_over_its_limit_is_400_paged_or_not(string paging)
    {
        AddRecipes(Me, 3);
        var longest = new string('a', RecipeListEndpoint.MaxSearchLength);
        var longestCategory = new string('a', RecipeListEndpoint.MaxCategoryLength);

        await AssertBadRequest(
            await _api.Client.GetAsync($"/api/recipes?q={longest}a{paging}"),
            RecipeListEndpoint.SearchTooLongMessage);
        await AssertBadRequest(
            await _api.Client.GetAsync($"/api/recipes?category={longestCategory}a{paging}"),
            RecipeListEndpoint.CategoryTooLongMessage);

        // At the limit both are accepted (and simply match nothing).
        var atLimit = await OkJson(await _api.Client.GetAsync($"/api/recipes?q={longest}&category={longestCategory}{paging}"));
        Assert.Equal(0, atLimit.GetProperty("recipes").GetArrayLength());
    }

    [Theory]
    [InlineData("limit=0")]
    [InlineData("limit=201")]
    [InlineData("limit=-1")]
    [InlineData("limit=1.5")]
    [InlineData("limit=abc")]
    [InlineData("limit=")]
    [InlineData("limit=%2B5")]
    [InlineData("limit=%205")]
    [InlineData("limit=0005")]
    [InlineData("limit=1&limit=2")]
    public async Task A_bad_limit_is_400(string query)
    {
        await AssertBadRequest(
            await _api.Client.GetAsync("/api/recipes?" + query),
            $"limit must be a whole number from 1 to {RecipePageService.MaxLimit}.");
    }

    [Theory]
    [InlineData("continuation=")]
    [InlineData("continuation=garbage")]
    [InlineData("continuation=p1.AAAAAAAAAAAAAAAA.MTI")]
    [InlineData("continuation=%0D%0Ainjected")]
    [InlineData("continuation=a&continuation=b")]
    public async Task A_malformed_continuation_is_400(string query)
    {
        AddRecipes(Me, 3);

        await AssertBadRequest(
            await _api.Client.GetAsync("/api/recipes?limit=2&" + query),
            RecipePageService.InvalidContinuationMessage);
    }

    [Fact]
    public async Task An_oversized_continuation_is_400()
    {
        var huge = new string('A', RecipePageToken.MaxLength + 1);

        await AssertBadRequest(
            await _api.Client.GetAsync("/api/recipes?limit=2&continuation=" + huge),
            RecipePageService.InvalidContinuationMessage);
    }

    [Fact]
    public async Task A_continuation_without_limit_is_400()
    {
        await AssertBadRequest(
            await _api.Client.GetAsync("/api/recipes?continuation=abc"),
            "continuation must be sent with limit.");
    }

    [Fact]
    public async Task One_users_token_cannot_page_through_another_users_recipes()
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntra(tenant);
        for (var i = 1; i <= 4; i++)
        {
            api.Repository.Add(InMemoryRecipeRepository.Sample("user-a", $"a-{i}", $"A {i}", updatedAt: $"2025-01-01T00:0{i}:00.000Z"));
        }

        api.Repository.Add(InMemoryRecipeRepository.Sample("user-b", "b-1", "B 1"));
        var alice = Bearer(tenant, "user-a");
        var bob = Bearer(tenant, "user-b");

        var first = await OkJson(await SendAsync(api, alice, "/api/recipes?limit=2"));
        Assert.Equal(["a-4", "a-3"], Ids(first));
        var token = Uri.EscapeDataString(first.GetProperty("continuationToken").GetString()!);

        await AssertBadRequest(
            await SendAsync(api, bob, $"/api/recipes?limit=2&continuation={token}"),
            RecipePageService.InvalidContinuationMessage);

        // The owner can still use it, and Bob's own list is only his.
        Assert.Equal(["a-2", "a-1"], Ids(await OkJson(await SendAsync(api, alice, $"/api/recipes?limit=2&continuation={token}"))));
        Assert.Equal(["b-1"], Ids(await OkJson(await SendAsync(api, bob, "/api/recipes?limit=2"))));
    }

    [Fact]
    public async Task The_first_page_adds_the_samples_to_a_new_account()
    {
        _api.Samples.Originals = [InMemoryRecipeRepository.Sample("template", "seed-1", "Sample")];

        var body = await OkJson(await _api.Client.GetAsync("/api/recipes?limit=5"));

        Assert.Equal(["seed-1"], Ids(body));
    }

    private static string Bearer(FakeEntraTenant tenant, string oid) =>
        tenant.Token(new Dictionary<string, object> { ["oid"] = oid, ["name"] = oid });

    private static Task<HttpResponseMessage> SendAsync(TestApi api, string token, string url)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return api.Client.SendAsync(request);
    }
}
