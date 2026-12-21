using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The limits over HTTP: the per-user recipe cap is a 422 on create, import and samples restore
/// (keyed or not), a text field over its limit is a 400 naming the field, and an import too large
/// for one all-or-nothing save is a 413 asking the user to split it. Nothing is saved in any case.
/// </summary>
public sealed class RecipeLimitEndpointTests : IDisposable
{
    private const string Me = "local-dev-user";
    private const string LimitMessage = "You can keep up to 1,000 recipes. Delete some before adding more.";

    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    private void Fill(int count)
    {
        for (var i = 0; i < count; i++)
        {
            _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, $"have-{i}"));
        }
    }

    private int Mine => _api.Repository.All.Count(r => r.UserId == Me);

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

    private static async Task AssertError(HttpResponseMessage response, HttpStatusCode status, string message)
    {
        Assert.Equal(status, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(message, body.GetProperty("error").GetString());
    }

    public static TheoryData<string, string, string?> Writes() => new()
    {
        { "/api/recipes", "{\"title\":\"Soup\"}", null },
        { "/api/recipes", "{\"title\":\"Soup\"}", "limit-create-key-0001" },
        { "/api/recipes/import", "[{\"title\":\"Soup\"}]", null },
        { "/api/recipes/import", "[{\"title\":\"Soup\"}]", "limit-import-key-0001" },
    };

    [Theory]
    [MemberData(nameof(Writes))]
    public async Task A_write_past_the_recipe_cap_is_422_and_saves_nothing(string url, string json, string? key)
    {
        Fill(RecipeService.MaxRecipesPerUser);

        await AssertError(await PostAsync(url, json, key), HttpStatusCode.UnprocessableEntity, LimitMessage);

        Assert.Equal(RecipeService.MaxRecipesPerUser, Mine);
        Assert.Empty(_api.IdempotencyStore.All);
    }

    [Theory]
    [MemberData(nameof(Writes))]
    public async Task A_write_that_reaches_the_cap_exactly_is_saved(string url, string json, string? key)
    {
        Fill(RecipeService.MaxRecipesPerUser - 1);

        Assert.Equal(HttpStatusCode.Created, (await PostAsync(url, json, key)).StatusCode);

        Assert.Equal(RecipeService.MaxRecipesPerUser, Mine);
    }

    [Fact]
    public async Task A_samples_restore_past_the_cap_is_422()
    {
        _api.Samples.Originals = [InMemoryRecipeRepository.Sample(string.Empty, "seed-a")];
        Fill(RecipeService.MaxRecipesPerUser);

        await AssertError(
            await PostAsync("/api/recipes/samples/restore", "{\"mode\":\"missing\"}"),
            HttpStatusCode.UnprocessableEntity,
            LimitMessage);
        Assert.Equal(RecipeService.MaxRecipesPerUser, Mine);
    }

    [Theory]
    [InlineData("/api/recipes", "{\"title\":\"Soup\"}")]
    [InlineData("/api/recipes/import", "[{\"title\":\"Soup\"}]")]
    public async Task A_keyed_replay_at_the_cap_returns_the_original_result(string url, string json)
    {
        Fill(RecipeService.MaxRecipesPerUser - 1);
        const string key = "limit-replay-key-0001";
        var first = await PostAsync(url, json, key);
        Assert.Equal(HttpStatusCode.Created, first.StatusCode);

        var replay = await PostAsync(url, json, key);

        Assert.Equal(HttpStatusCode.Created, replay.StatusCode);
        Assert.Equal("true", Assert.Single(replay.Headers.GetValues("Idempotent-Replayed")));
        Assert.Equal(await first.Content.ReadAsStringAsync(), await replay.Content.ReadAsStringAsync());
        Assert.Equal(RecipeService.MaxRecipesPerUser, Mine);
    }

    [Fact]
    public async Task A_create_with_a_title_over_its_limit_is_400_naming_the_field()
    {
        var json = JsonSerializer.Serialize(new { title = new string('t', 201) });

        await AssertError(await PostAsync("/api/recipes", json), HttpStatusCode.BadRequest, "title must be at most 200 characters.");

        Assert.Empty(_api.Repository.All);
    }

    [Fact]
    public async Task An_import_with_a_step_over_its_limit_is_400_naming_the_entry_and_field()
    {
        var json = JsonSerializer.Serialize(new object[]
        {
            new { title = "Fine" },
            new { title = "Long step", steps = new[] { new string('s', 2001) } },
        });

        await AssertError(
            await PostAsync("/api/recipes/import", json, "limit-import-key-0002"),
            HttpStatusCode.BadRequest,
            "Recipe 2: Each step must be at most 2000 characters.");

        Assert.Empty(_api.Repository.All);
        Assert.Empty(_api.IdempotencyStore.All);
    }

    [Fact]
    public async Task An_update_with_a_tag_over_its_limit_is_400()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1"));
        var json = JsonSerializer.Serialize(new { tags = new[] { new string('g', 51) } });

        var response = await _api.Client.PutAsync("/api/recipes/r-1", new StringContent(json, Encoding.UTF8, "application/json"));

        await AssertError(response, HttpStatusCode.BadRequest, "Each tag must be at most 50 characters.");
        Assert.Equal(["quick"], _api.Repository.All.Single().Tags);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("too-large-import-key-0001")]
    public async Task A_non_ascii_import_too_large_for_one_save_is_413_and_saves_nothing(string? key)
    {
        // 100 recipes of 5,000 'é': under the 1 MiB body cap, about 3 MB as stored (\u00e9 each).
        var entries = Enumerable.Range(1, 100).Select(i => new { title = $"R{i}", notes = new string('é', 5000) });
        var json = JsonSerializer.Serialize(entries, new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
        Assert.True(Encoding.UTF8.GetByteCount(json) < 1024 * 1024);

        await AssertError(
            await PostAsync("/api/recipes/import", json, key),
            HttpStatusCode.RequestEntityTooLarge,
            "This import is too large to save in one go. Split it into smaller files and import them one at a time.");

        Assert.Empty(_api.Repository.All);
        Assert.Empty(_api.IdempotencyStore.All);
        Assert.Empty(_api.ErrorLogs());
    }
}
