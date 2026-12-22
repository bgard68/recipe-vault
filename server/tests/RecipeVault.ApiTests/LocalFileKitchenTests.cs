using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The meal plan and the shopping list over the app's real local-file stores, in a temporary
/// folder: the recipe routes cannot see or touch them, and "delete my data" removes the chosen ones.
/// </summary>
public sealed class LocalFileKitchenTests : IDisposable
{
    private const string Plan = """{"entries":[{"id":"e-1","date":"2026-12-24","recipeId":"seed-1","title":"Soup","servings":4}]}""";
    private const string List = """{"items":[{"id":"i-1","amount":"2","unit":"cups","item":"flour","checked":false,"sources":["Bread"]}]}""";

    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-kitchen-" + Guid.NewGuid().ToString("N"));
    private readonly TestApi _api;

    public LocalFileKitchenTests()
    {
        _api = TestApi.LocalDevOverLocalFile(Path.Combine(_directory, "recipes.json"));
    }

    public void Dispose()
    {
        _api.Dispose();
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    private async Task<HttpStatusCode> StatusAsync(HttpMethod method, string url, string? json = null, string? header = null, string? value = null)
    {
        using var request = new HttpRequestMessage(method, url);
        if (json is not null)
        {
            request.Content = new StringContent(json, Encoding.UTF8, "application/json");
        }

        if (header is not null)
        {
            request.Headers.TryAddWithoutValidation(header, value);
        }

        return (await _api.Client.SendAsync(request)).StatusCode;
    }

    private Task<HttpStatusCode> DeletePartAsync(string part) =>
        StatusAsync(HttpMethod.Delete, $"/api/me/data?parts={part}", null, "X-Confirm-Delete-All", "delete-chosen-data");

    private async Task SaveBothAsync()
    {
        Assert.Equal(HttpStatusCode.OK, await StatusAsync(HttpMethod.Put, "/api/meal-plan", Plan, "If-Match", "\"none\""));
        Assert.Equal(HttpStatusCode.OK, await StatusAsync(HttpMethod.Put, "/api/shopping-list", List, "If-Match", "\"none\""));
    }

    private async Task<List<string?>> RecipeIdsAsync() =>
        (await _api.Client.GetFromJsonAsync<JsonElement>("/api/recipes")).GetProperty("recipes")
            .EnumerateArray().Select(r => r.GetProperty("id").GetString()).ToList();

    [Fact]
    public async Task The_recipe_routes_cannot_see_or_touch_the_documents()
    {
        var before = await RecipeIdsAsync();
        await SaveBothAsync();

        Assert.Equal(before, await RecipeIdsAsync());
        foreach (var id in new[] { "userdoc-meal-plan", "userdoc-shopping-list", "meal-plan", "shopping-list" })
        {
            Assert.Equal(HttpStatusCode.NotFound, await StatusAsync(HttpMethod.Get, $"/api/recipes/{id}"));
            Assert.Equal(HttpStatusCode.NotFound, await StatusAsync(HttpMethod.Put, $"/api/recipes/{id}", """{"title":"x"}"""));
            Assert.Equal(HttpStatusCode.NotFound, await StatusAsync(HttpMethod.Delete, $"/api/recipes/{id}"));
        }

        // An import that claims a document's id gets a new one of the server's.
        using var import = new StringContent("""[{"id":"userdoc-meal-plan","docType":"user-document","title":"x"}]""", Encoding.UTF8, "application/json");
        var answer = await (await _api.Client.PostAsync("/api/recipes/import", import)).Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(Guid.TryParse(answer.GetProperty("recipes")[0].GetProperty("id").GetString(), out _));

        Assert.Equal(Plan, await _api.Client.GetStringAsync("/api/meal-plan"));
        Assert.Equal(List, await _api.Client.GetStringAsync("/api/shopping-list"));
    }

    [Fact]
    public async Task Deleting_one_part_at_a_time_leaves_the_others_in_the_files()
    {
        await SaveBothAsync();
        Assert.Equal(HttpStatusCode.Created, await StatusAsync(HttpMethod.Post, "/api/recipes", """{"title":"Kept"}"""));

        Assert.Equal(HttpStatusCode.OK, await DeletePartAsync("mealPlan"));
        Assert.Equal("""{"entries":[]}""", await _api.Client.GetStringAsync("/api/meal-plan"));
        Assert.Equal(List, await _api.Client.GetStringAsync("/api/shopping-list"));
        Assert.NotEmpty(await RecipeIdsAsync());

        Assert.Equal(HttpStatusCode.OK, await DeletePartAsync("recipes"));
        Assert.Empty(await RecipeIdsAsync());
        Assert.Equal(List, await _api.Client.GetStringAsync("/api/shopping-list"));

        Assert.Equal(HttpStatusCode.OK, await DeletePartAsync("shoppingList"));
        Assert.Equal("""{"items":[]}""", await _api.Client.GetStringAsync("/api/shopping-list"));
    }
}
