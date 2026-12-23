using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;
using static RecipeVault.Tests.StoredDocumentFixtures;

namespace RecipeVault.ApiTests;

/// <summary>
/// The whole API over the real local-file stores, whose files another version of the app wrote: a
/// newer version's fields stay in the store, never reach a client and never come from one, and an
/// older version's documents are answered on every route instead of with a 500.
/// </summary>
public sealed class StoredShapeEndpointTests : IDisposable
{
    private const string Me = SharingApi.Me;

    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-api-shape-" + Guid.NewGuid().ToString("N"));

    /// <summary>
    /// Started by the first request, so after the test wrote its files: the app reads the store as
    /// soon as it starts (StartupStoreCheck), and fills a recipe file that is not there yet.
    /// </summary>
    private readonly Lazy<TestApi> _api;

    public StoredShapeEndpointTests()
    {
        Directory.CreateDirectory(_directory);
        _api = new Lazy<TestApi>(() => TestApi.LocalDevWith(services =>
        {
            services.RemoveAll<IRecipeRepository>();
            services.AddSingleton<IRecipeRepository>(_ => new LocalFileRecipeRepository(RecipeFile));
            services.RemoveAll<IUserDocumentStore>();
            services.AddSingleton<IUserDocumentStore>(_ => new LocalFileUserDocumentStore(RecipeFile));
            services.RemoveAll<IRecipeShareStore>();
            services.AddSingleton<IRecipeShareStore>(_ => new LocalFileRecipeShareStore(RecipeFile, TimeProvider.System));
            services.Configure<SharingOptions>(options => options.ReportEmail = SharingApi.ReportEmail);
        }));
    }

    /// <summary>Every field of a recipe but the two it is found by. A field added later is here by itself.</summary>
    public static TheoryData<string> RecipeFields =>
        [.. typeof(Recipe).GetProperties().Select(p => JsonNamingPolicy.CamelCase.ConvertName(p.Name)).Except(["id", "userId"])];

    private string RecipeFile => Path.Combine(_directory, "recipes.json");

    private string DocumentFile => RecipeFile + ".documents.json";

    public void Dispose()
    {
        if (_api.IsValueCreated)
        {
            _api.Value.Dispose();
        }

        Directory.Delete(_directory, recursive: true);
    }

    private Task StoreAsync(params JsonNode[] recipes) => File.WriteAllTextAsync(RecipeFile, new JsonArray(recipes).ToJsonString());

    private static async Task<JsonArray> FileAsync(string path) => JsonNode.Parse(await File.ReadAllTextAsync(path))!.AsArray();

    /// <summary>Sends the request, which must succeed, and gives its body.</summary>
    private async Task<string> SendAsync(HttpMethod method, string url, string? json = null, string? ifMatch = null)
    {
        using var request = new HttpRequestMessage(method, url);
        if (json is not null)
        {
            request.Content = new StringContent(json, Encoding.UTF8, "application/json");
        }

        if (ifMatch is not null)
        {
            request.Headers.TryAddWithoutValidation("If-Match", ifMatch);
        }

        using var response = await _api.Value.Client.SendAsync(request);
        var body = await response.Content.ReadAsStringAsync();
        Assert.True(response.IsSuccessStatusCode, $"{method} {url}: {(int)response.StatusCode} {body}");
        return body;
    }

    private static string TokenIn(string body) => (string)JsonNode.Parse(body)!["token"]!;

    private Task StoreDocumentsAsync() => File.WriteAllTextAsync(DocumentFile, new JsonArray(
        new JsonObject { ["userId"] = Me, ["kind"] = "meal-plan", ["version"] = "\"v1\"", ["content"] = NewerPlan() },
        new JsonObject { ["userId"] = Me, ["kind"] = "shopping-list", ["version"] = "\"v1\"", ["content"] = NewerList() }).ToJsonString());

    [Fact]
    public async Task Unknown_stored_fields_never_reach_a_client_and_are_still_stored_afterwards()
    {
        await StoreAsync(NewerRecipe(Me, "r-1"));
        await StoreDocumentsAsync();

        var token = TokenIn(await SendAsync(HttpMethod.Post, "/api/recipes/r-1/share"));
        var answers = new List<string>
        {
            await SendAsync(HttpMethod.Get, "/api/recipes"),
            await SendAsync(HttpMethod.Get, "/api/recipes?limit=1"),
            await SendAsync(HttpMethod.Get, "/api/recipes?q=toast"),
            await SendAsync(HttpMethod.Get, "/api/recipes/r-1"),
            await SendAsync(HttpMethod.Put, "/api/recipes/r-1", """{"favorite":true}"""),
            await SendAsync(HttpMethod.Post, "/api/shared", JsonSerializer.Serialize(new { token })),
            await SendAsync(HttpMethod.Get, "/api/meal-plan"),
            await SendAsync(HttpMethod.Get, "/api/shopping-list"),
            await SendAsync(
                HttpMethod.Put,
                "/api/meal-plan",
                """{"entries":[{"id":"e-1","date":"2026-12-24","recipeId":"r-1","title":"Soup","servings":2}]}""",
                "\"v1\""),
            await SendAsync(
                HttpMethod.Put,
                "/api/shopping-list",
                """{"items":[{"id":"s-1","amount":"2","unit":"cups","item":"flour","checked":true,"sources":[]}]}""",
                "\"v1\""),
        };

        Assert.All(answers, answer => Assert.DoesNotContain(Extra, answer, StringComparison.OrdinalIgnoreCase));
        Assert.All(answers, answer => Assert.DoesNotContain(Marker, answer, StringComparison.Ordinal));
        var recipe = Assert.Single(await FileAsync(RecipeFile))!;
        Assert.True((bool)recipe["favorite"]!);
        Assert.True(SameJson(NewerValue(), recipe[Extra]));
        Assert.Equal(2, ExtraByRow(recipe["ingredients"]).Count);
        var documents = await FileAsync(DocumentFile);
        Assert.All(documents, document => Assert.True(SameJson(NewerValue(), document!["content"]![Extra])));
        Assert.Equal(["e-1"], ExtraByRow(documents[0]!["content"]!["entries"]).Keys);
        Assert.Equal(["s-1"], ExtraByRow(documents[1]!["content"]!["items"]).Keys);
    }

    /// <summary>
    /// Neither under a name nobody knows nor over the value a newer version stored, also when the web
    /// app sends such a field back in a row of the meal plan or shopping list, as it does.
    /// </summary>
    [Fact]
    public async Task Unknown_fields_a_client_sends_are_not_stored()
    {
        await StoreAsync(NewerRecipe(Me, "r-1"));
        await StoreDocumentsAsync();
        const string sent = """
            {"title":"Sent","evil":"SENT","fromNewerVersion":"SENT","_etag":"SENT","docType":"SENT","ttl":1,
             "ingredients":[{"id":"i-1","item":"bread","evil":"SENT","fromNewerVersion":"SENT"}]}
            """;

        await SendAsync(HttpMethod.Put, "/api/recipes/r-1", sent);
        await SendAsync(HttpMethod.Post, "/api/recipes", sent);
        await SendAsync(HttpMethod.Post, "/api/recipes/import", $"[{sent}]");
        await SendAsync(
            HttpMethod.Put,
            "/api/meal-plan",
            """
            {"evil":"SENT","fromNewerVersion":"SENT","entries":[
              {"id":"e-1","date":"2026-12-24","recipeId":"r-1","title":"Soup","servings":2,"evil":"SENT","fromNewerVersion":"SENT"},
              {"id":"e-9","date":"2026-12-24","recipeId":"r-1","title":"Soup","servings":2,"evil":"SENT","fromNewerVersion":"SENT"}]}
            """,
            "\"v1\"");
        await SendAsync(
            HttpMethod.Put,
            "/api/shopping-list",
            """
            {"evil":"SENT","fromNewerVersion":"SENT","items":[
              {"id":"s-1","amount":"","unit":"","item":"flour","checked":true,"sources":[],"evil":"SENT","fromNewerVersion":"SENT"}]}
            """,
            "\"v1\"");

        var recipes = await FileAsync(RecipeFile);
        Assert.Equal(3, recipes.Count);
        Assert.All(recipes, recipe => Assert.Equal("Sent", (string)recipe!["title"]!));
        var updated = recipes.Single(r => (string)r!["id"]! == "r-1")!;
        Assert.True(SameJson(NewerValue(), updated[Extra]));
        Assert.Equal("NEWER-ONLY first", Assert.Single(ExtraByRow(updated["ingredients"])).Value);
        var documents = await FileAsync(DocumentFile);
        Assert.Equal(new Dictionary<string, string> { ["e-1"] = "NEWER-ONLY first" }, ExtraByRow(documents[0]!["content"]!["entries"]));
        Assert.Equal(new Dictionary<string, string> { ["s-1"] = "NEWER-ONLY first" }, ExtraByRow(documents[1]!["content"]!["items"]));
        Assert.DoesNotContain("SENT", await File.ReadAllTextAsync(RecipeFile), StringComparison.Ordinal);
        Assert.DoesNotContain("SENT", await File.ReadAllTextAsync(DocumentFile), StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(RecipeFields))]
    public async Task A_stored_recipe_without_a_field_is_answered_on_every_route(string field)
    {
        await StoreAsync(PlainRecipe(Me, "older", without: field), PlainRecipe(Me, "whole"));

        foreach (var url in new[]
        {
            "/api/recipes", "/api/recipes?limit=1", "/api/recipes?q=no+such+text", "/api/recipes?q=%23quick+toast",
            "/api/recipes?q=%23quick&limit=1", "/api/recipes?category=Breakfast&favorite=true", "/api/recipes/older",
        })
        {
            await SendAsync(HttpMethod.Get, url);
        }

        // Every field the web app reads without a check is there.
        var older = JsonNode.Parse(await SendAsync(HttpMethod.Get, "/api/recipes/older"))!.AsObject();
        var whole = JsonNode.Parse(await SendAsync(HttpMethod.Get, "/api/recipes/whole"))!.AsObject();
        Assert.Equal(whole.Select(p => p.Key).Except(["imageUrl"]), older.Select(p => p.Key).Except(["imageUrl"]));

        var token = TokenIn(await SendAsync(HttpMethod.Post, "/api/recipes/older/share"));
        await SendAsync(HttpMethod.Post, "/api/shared", JsonSerializer.Serialize(new { token }));
        await SendAsync(HttpMethod.Post, "/api/recipes/samples/restore", """{"mode":"reset"}""");
        await SendAsync(HttpMethod.Put, "/api/recipes/older", """{"rating":2}""");
        await SendAsync(HttpMethod.Get, "/api/recipes/older/share");
        await SendAsync(HttpMethod.Delete, "/api/recipes/older");
        Assert.Empty(_api.Value.ErrorLogs());
    }
}
