using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The HTTP contract the React frontend relies on (src/api/authApi.ts, src/api/recipesApi.ts):
/// routes, status codes, JSON field names and the { "error": "..." } shape.
/// </summary>
public sealed class RecipeEndpointTests : IDisposable
{
    private const string Me = "local-dev-user";
    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    private Task<HttpResponseMessage> SendJsonAsync(HttpMethod method, string url, string json) =>
        _api.Client.SendAsync(new HttpRequestMessage(method, url)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        });

    private static async Task<JsonElement> JsonOf(HttpResponseMessage response, HttpStatusCode expected)
    {
        Assert.Equal(expected, response.StatusCode);
        Assert.StartsWith("application/json", response.Content.Headers.ContentType?.ToString());
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static async Task AssertError(HttpResponseMessage response, HttpStatusCode status, string message)
    {
        var body = await JsonOf(response, status);
        Assert.Equal(JsonValueKind.Object, body.ValueKind);
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(message, body.GetProperty("error").GetString());
    }

    private static string[] Names(JsonElement element) => element.EnumerateObject().Select(p => p.Name).ToArray();

    [Fact]
    public async Task Health_reports_status_storage_auth_mode_and_whether_signed_in()
    {
        var body = await JsonOf(await _api.Client.GetAsync("/api/health"), HttpStatusCode.OK);

        Assert.Equal(["status", "storage", "authMode", "authenticated"], Names(body));
        Assert.Equal("ok", body.GetProperty("status").GetString());
        Assert.Equal("local-file", body.GetProperty("storage").GetString());
        Assert.Equal("entra-external-id", body.GetProperty("authMode").GetString());
        Assert.True(body.GetProperty("authenticated").GetBoolean());
    }

    [Fact]
    public async Task Auth_status_reports_provider_configuration_storage_and_sign_in()
    {
        var body = await JsonOf(await _api.Client.GetAsync("/api/auth/status"), HttpStatusCode.OK);

        Assert.Equal(["provider", "entraConfigured", "storage", "authenticated"], Names(body));
        Assert.Equal("entra-external-id", body.GetProperty("provider").GetString());
        Assert.False(body.GetProperty("entraConfigured").GetBoolean());
        Assert.True(body.GetProperty("authenticated").GetBoolean());
    }

    [Fact]
    public async Task Anonymous_callers_get_401_with_the_original_messages()
    {
        using var anonymous = TestApi.Create("Production");

        var health = await JsonOf(await anonymous.Client.GetAsync("/api/health"), HttpStatusCode.OK);
        Assert.False(health.GetProperty("authenticated").GetBoolean());

        await AssertError(await anonymous.Client.GetAsync("/api/recipes"), HttpStatusCode.Unauthorized, "Please sign in to view your recipes.");
        foreach (var response in new[]
        {
            await anonymous.Client.GetAsync("/api/auth/me"),
            await anonymous.Client.GetAsync("/api/recipes/x"),
            await anonymous.Client.PostAsync("/api/recipes", new StringContent("{\"title\":\"T\"}")),
            await anonymous.Client.PutAsync("/api/recipes/x", new StringContent("{}")),
            await anonymous.Client.DeleteAsync("/api/recipes/x"),
            await anonymous.Client.PostAsync("/api/recipes/import", new StringContent("[]")),
        })
        {
            await AssertError(response, HttpStatusCode.Unauthorized, "Authentication required.");
        }

        Assert.Empty(anonymous.Repository.All);
    }

    [Fact]
    public async Task List_returns_storage_user_and_only_the_callers_recipes_newest_first()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "old", "Old", updatedAt: "2025-01-01T00:00:00.000Z"));
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "new", "New", updatedAt: "2025-06-01T00:00:00.000Z"));
        _api.Repository.Add(InMemoryRecipeRepository.Sample("someone-else", "theirs", "Theirs"));

        var body = await JsonOf(await _api.Client.GetAsync("/api/recipes"), HttpStatusCode.OK);

        Assert.Equal(["storage", "user", "recipes", "etags", "continuationToken"], Names(body));
        Assert.Equal(JsonValueKind.Null, body.GetProperty("continuationToken").ValueKind);
        Assert.Equal(Me, body.GetProperty("user").GetProperty("userId").GetString());
        Assert.Equal(["new", "old"], body.GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("id").GetString()));
    }

    [Fact]
    public async Task List_applies_the_query_filters()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "a", "Pancakes") with { Favorite = true });
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "b", "Chili") with { Category = "Dinner" });

        async Task<string[]> Ids(string query) =>
            (await JsonOf(await _api.Client.GetAsync("/api/recipes" + query), HttpStatusCode.OK))
                .GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("id").GetString()!).Order().ToArray();

        Assert.Equal(["a", "b"], await Ids("?category=All"));
        Assert.Equal(["b"], await Ids("?category=Dinner"));
        Assert.Equal(["a"], await Ids("?favorite=true"));
        Assert.Equal(["a"], await Ids("?q=PANCAKE"));
    }

    /// <summary>q reads #tags as the web app's search box does (RecipeSearch has a test per rule).</summary>
    [Fact]
    public async Task List_q_treats_hash_words_as_exact_tag_filters_like_the_web_app()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "vegan", "Pancakes") with { Tags = ["vegan"] });
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "veg", "Pancakes") with { Tags = ["vegetarian"] });
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "two", "Chili") with { Tags = ["weeknight dinner"] });

        async Task<string[]> Ids(string q) =>
            (await JsonOf(await _api.Client.GetAsync("/api/recipes?q=" + Uri.EscapeDataString(q)), HttpStatusCode.OK))
                .GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("id").GetString()!).Order().ToArray();

        Assert.Equal(["vegan"], await Ids("#VEGAN"));
        Assert.Empty(await Ids("#veg"));
        Assert.Equal(["veg", "vegan"], await Ids("veg"));
        Assert.Equal(["vegan"], await Ids("#vegan pancakes"));
        Assert.Equal(["two"], await Ids("#\"weeknight dinner\""));
    }

    [Fact]
    public async Task Create_returns_201_with_the_normalized_recipe_in_the_contract_shape()
    {
        var response = await SendJsonAsync(HttpMethod.Post, "/api/recipes", """
            {
              "title": "  Chili  ", "category": "Nope", "difficulty": "Hard",
              "prepTime": "15", "cookTime": 99999, "servings": 0, "rating": 4.6, "favorite": true,
              "tags": ["Spicy", "spicy", " BEANS ", 7], "steps": [" Brown. ", ""],
              "ingredients": [{ "item": " beans ", "amount": "2", "unit": "cans" }, { "amount": "1" }],
              "imageUrl": "https://example.com/chili.png", "notes": " n ", "userId": "spoofed", "id": "spoofed"
            }
            """);

        var recipe = await JsonOf(response, HttpStatusCode.Created);
        Assert.Equal(
            ["id", "userId", "title", "description", "category", "difficulty", "prepTime", "cookTime", "servings", "rating",
             "favorite", "tags", "ingredients", "steps", "notes", "imageUrl", "createdAt", "updatedAt"],
            Names(recipe));
        Assert.NotEqual("spoofed", recipe.GetProperty("id").GetString());
        Assert.Equal(Me, recipe.GetProperty("userId").GetString());
        Assert.Equal("Chili", recipe.GetProperty("title").GetString());
        Assert.Equal("Dinner", recipe.GetProperty("category").GetString());
        Assert.Equal("Hard", recipe.GetProperty("difficulty").GetString());
        Assert.Equal(15, recipe.GetProperty("prepTime").GetInt32());
        Assert.Equal(2880, recipe.GetProperty("cookTime").GetInt32());
        Assert.Equal(1, recipe.GetProperty("servings").GetInt32());
        Assert.Equal(5, recipe.GetProperty("rating").GetInt32());
        Assert.Equal(["spicy", "beans"], recipe.GetProperty("tags").EnumerateArray().Select(t => t.GetString()));
        Assert.Equal(["Brown."], recipe.GetProperty("steps").EnumerateArray().Select(t => t.GetString()));
        var ingredient = Assert.Single(recipe.GetProperty("ingredients").EnumerateArray());
        Assert.Equal(["id", "amount", "unit", "item"], Names(ingredient));
        Assert.Equal("beans", ingredient.GetProperty("item").GetString());
        Assert.Matches(@"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$", recipe.GetProperty("createdAt").GetString());

        var stored = Assert.Single(_api.Repository.All);
        Assert.Equal(Me, stored.UserId);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("{\"title\":\"   \"}")]
    [InlineData("{\"title\":42}")]
    [InlineData("[]")]
    [InlineData("null")]
    public async Task Create_without_a_title_is_400(string json)
    {
        await AssertError(await SendJsonAsync(HttpMethod.Post, "/api/recipes", json), HttpStatusCode.BadRequest, "Recipe title is required.");
        Assert.Empty(_api.Repository.All);
    }

    [Theory]
    [InlineData("imageUrl", "javascript:alert(1)", "imageUrl must be an http(s) URL.")]
    [InlineData("sourceUrl", "data:text/html,x", "sourceUrl must be an http(s) URL.")]
    [InlineData("imageUrl", "/relative.png", "imageUrl must be an http(s) URL.")]
    public async Task Create_with_a_bad_link_is_400(string field, string value, string message)
    {
        var json = JsonSerializer.Serialize(new Dictionary<string, string> { ["title"] = "T", [field] = value });
        await AssertError(await SendJsonAsync(HttpMethod.Post, "/api/recipes", json), HttpStatusCode.BadRequest, message);
    }

    [Theory]
    [InlineData("imageUrl")]
    [InlineData("sourceUrl")]
    public async Task Create_with_an_http_link_is_400(string field)
    {
        var json = JsonSerializer.Serialize(new Dictionary<string, string> { ["title"] = "T", [field] = "http://example.com/x" });
        await AssertError(await SendJsonAsync(HttpMethod.Post, "/api/recipes", json), HttpStatusCode.BadRequest, $"{field} must be an https URL.");
        Assert.Empty(_api.Repository.All);
    }

    [Fact]
    public async Task Update_keeps_a_stored_http_link_resent_unchanged_but_refuses_a_new_one()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1") with
        {
            ImageUrl = "http://example.com/old.png",
            SourceUrl = "http://example.com/recipe",
        });

        // The web form resends every field: the stored http links must not block the save.
        var updated = await JsonOf(
            await SendJsonAsync(
                HttpMethod.Put,
                "/api/recipes/r-1",
                """{ "title": "Toast v2", "imageUrl": "http://example.com/old.png", "sourceUrl": "http://example.com/recipe" }"""),
            HttpStatusCode.OK);
        Assert.Equal("Toast v2", updated.GetProperty("title").GetString());
        Assert.Equal("http://example.com/old.png", updated.GetProperty("imageUrl").GetString());
        Assert.Equal("http://example.com/recipe", updated.GetProperty("sourceUrl").GetString());

        await AssertError(
            await SendJsonAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "sourceUrl": "http://example.com/other" }"""),
            HttpStatusCode.BadRequest,
            "sourceUrl must be an https URL.");
        Assert.Equal("http://example.com/recipe", _api.Repository.All.Single().SourceUrl);
    }

    [Fact]
    public async Task Import_with_an_http_link_is_400_and_names_the_entry()
    {
        var json = """[{"title":"Good"},{"title":"Bad","imageUrl":"http://example.com/a.png"}]""";

        await AssertError(
            await SendJsonAsync(HttpMethod.Post, "/api/recipes/import", json),
            HttpStatusCode.BadRequest,
            "Recipe 2: imageUrl must be an https URL.");
        Assert.Empty(_api.Repository.All);
    }

    [Fact]
    public async Task Create_with_an_over_long_link_is_400()
    {
        var json = JsonSerializer.Serialize(new { title = "T", sourceUrl = "https://example.com/" + new string('a', 2048) });
        await AssertError(await SendJsonAsync(HttpMethod.Post, "/api/recipes", json), HttpStatusCode.BadRequest, "sourceUrl must be at most 2048 characters.");
    }

    [Theory]
    [InlineData("")]
    [InlineData("{ nope")]
    [InlineData("{\"title\":\"T\",}")]
    public async Task Malformed_json_is_400(string json)
    {
        await AssertError(await SendJsonAsync(HttpMethod.Post, "/api/recipes", json), HttpStatusCode.BadRequest, "Invalid JSON body.");
    }

    [Fact]
    public async Task Get_returns_the_recipe_or_404()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1"));
        _api.Repository.Add(InMemoryRecipeRepository.Sample("someone-else", "theirs"));

        var recipe = await JsonOf(await _api.Client.GetAsync("/api/recipes/r-1"), HttpStatusCode.OK);
        Assert.Equal("r-1", recipe.GetProperty("id").GetString());

        await AssertError(await _api.Client.GetAsync("/api/recipes/missing"), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertError(await _api.Client.GetAsync("/api/recipes/theirs"), HttpStatusCode.NotFound, "Recipe not found.");
    }

    [Fact]
    public async Task Update_changes_only_the_sent_fields_and_keeps_created_at()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1") with { ImageUrl = "https://example.com/a.png" });

        var updated = await JsonOf(
            await SendJsonAsync(HttpMethod.Put, "/api/recipes/r-1", """{ "rating": 1, "imageUrl": "" }"""),
            HttpStatusCode.OK);

        Assert.Equal("Toast", updated.GetProperty("title").GetString());
        Assert.Equal(1, updated.GetProperty("rating").GetInt32());
        Assert.False(updated.TryGetProperty("imageUrl", out _));
        Assert.Equal("2025-01-01T00:00:00.000Z", updated.GetProperty("createdAt").GetString());
        Assert.NotEqual("2025-01-01T00:00:00.000Z", updated.GetProperty("updatedAt").GetString());
    }

    [Fact]
    public async Task Update_errors_match_the_original_api()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1"));
        _api.Repository.Add(InMemoryRecipeRepository.Sample("someone-else", "theirs"));

        await AssertError(await SendJsonAsync(HttpMethod.Put, "/api/recipes/missing", "{}"), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertError(await SendJsonAsync(HttpMethod.Put, "/api/recipes/theirs", "{\"title\":\"Mine\"}"), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertError(await SendJsonAsync(HttpMethod.Put, "/api/recipes/r-1", "{\"title\":\" \"}"), HttpStatusCode.BadRequest, "Recipe title is required.");
        await AssertError(
            await SendJsonAsync(HttpMethod.Put, "/api/recipes/r-1", "{\"title\":\"\",\"imageUrl\":\"javascript:x\"}"),
            HttpStatusCode.BadRequest,
            "imageUrl must be an http(s) URL.");
        Assert.Equal("Toast", _api.Repository.All.Single(r => r.Id == "theirs").Title);
    }

    [Fact]
    public async Task Delete_returns_deleted_and_id_then_404()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1"));
        _api.Repository.Add(InMemoryRecipeRepository.Sample("someone-else", "theirs"));

        var body = await JsonOf(await _api.Client.DeleteAsync("/api/recipes/r-1"), HttpStatusCode.OK);
        Assert.Equal(["deleted", "id"], Names(body));
        Assert.True(body.GetProperty("deleted").GetBoolean());
        Assert.Equal("r-1", body.GetProperty("id").GetString());

        await AssertError(await _api.Client.DeleteAsync("/api/recipes/r-1"), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertError(await _api.Client.DeleteAsync("/api/recipes/theirs"), HttpStatusCode.NotFound, "Recipe not found.");
        Assert.Single(_api.Repository.All);
    }

    [Theory]
    [InlineData("""[{"title":"A"},{"title":"  "},{"no":"title"},7,{"title":"B"}]""")]
    [InlineData("""{"recipes":[{"title":"A"},{"title":"B"}]}""")]
    public async Task Import_accepts_an_array_or_a_recipes_property_and_skips_untitled_entries(string json)
    {
        var body = await JsonOf(await SendJsonAsync(HttpMethod.Post, "/api/recipes/import", json), HttpStatusCode.Created);

        Assert.Equal(["importedCount", "recipes", "etags"], Names(body));
        Assert.Equal(2, body.GetProperty("importedCount").GetInt32());
        Assert.Equal(["A", "B"], body.GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("title").GetString()));
        Assert.Equal(2, _api.Repository.All.Count);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("{\"recipes\":{}}")]
    [InlineData("\"recipes\"")]
    public async Task Import_of_something_other_than_an_array_is_400(string json)
    {
        await AssertError(await SendJsonAsync(HttpMethod.Post, "/api/recipes/import", json), HttpStatusCode.BadRequest, "Expected an array of recipes.");
    }

    [Fact]
    public async Task Import_reads_an_ingredient_name_when_it_has_no_item()
    {
        var json = """
            [{ "title": "Bread", "ingredients": [
              { "name": " flour ", "amount": "3", "unit": "cups" },
              { "item": "   ", "name": "salt" },
              { "item": "water", "name": "ignored" },
              { "amount": "1" }
            ] }]
            """;

        var body = await JsonOf(await SendJsonAsync(HttpMethod.Post, "/api/recipes/import", json), HttpStatusCode.Created);

        var ingredients = body.GetProperty("recipes")[0].GetProperty("ingredients").EnumerateArray().ToList();
        Assert.Equal(["flour", "salt", "water"], ingredients.Select(i => i.GetProperty("item").GetString()));
        Assert.All(ingredients, i => Assert.Equal(["id", "amount", "unit", "item"], Names(i)));
        Assert.Equal(("3", "cups"), (ingredients[0].GetProperty("amount").GetString(), ingredients[0].GetProperty("unit").GetString()));
        Assert.Equal(3, Assert.Single(_api.Repository.All).Ingredients.Count);
    }

    [Fact]
    public async Task Import_is_all_or_nothing_and_names_the_failing_entry()
    {
        var json = """[{"title":"Good"},{"title":"Bad","sourceUrl":"javascript:alert(1)"},{"title":"Also good"}]""";

        await AssertError(
            await SendJsonAsync(HttpMethod.Post, "/api/recipes/import", json),
            HttpStatusCode.BadRequest,
            "Recipe 2: sourceUrl must be an http(s) URL.");
        Assert.Empty(_api.Repository.All);
    }

    [Fact]
    public async Task Import_keeps_at_most_one_hundred_recipes()
    {
        var json = JsonSerializer.Serialize(Enumerable.Range(1, 120).Select(i => new { title = $"R{i}" }));

        var body = await JsonOf(await SendJsonAsync(HttpMethod.Post, "/api/recipes/import", json), HttpStatusCode.Created);

        Assert.Equal(100, body.GetProperty("importedCount").GetInt32());
    }

    [Fact]
    public async Task Every_api_response_is_marked_no_store()
    {
        var responses = new[]
        {
            await _api.Client.GetAsync("/api/health"),
            await _api.Client.GetAsync("/api/recipes"),
            await _api.Client.GetAsync("/api/recipes/missing"),
            await SendJsonAsync(HttpMethod.Post, "/api/recipes", "{ nope"),
        };

        Assert.All(responses, r => Assert.Equal("no-store", r.Headers.CacheControl?.ToString()));
    }
}
