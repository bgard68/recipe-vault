using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Samples;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Sample recipes over HTTP: a new account's first list includes them, and
/// POST /api/recipes/samples/restore brings back the missing ones or resets them all.
/// </summary>
public sealed class SampleRecipeEndpointTests : IDisposable
{
    private const string Me = "local-dev-user";
    private const string RestoreUrl = "/api/recipes/samples/restore";
    private const string ModeMessage = "Expected { \"mode\": \"missing\" } or { \"mode\": \"reset\" }.";

    private readonly TestApi _api = TestApi.LocalDev();

    public SampleRecipeEndpointTests() =>
        _api.Samples.Originals =
        [
            InMemoryRecipeRepository.Sample(string.Empty, "seed-a", "Sample A"),
            InMemoryRecipeRepository.Sample(string.Empty, "seed-b", "Sample B"),
        ];

    public void Dispose() => _api.Dispose();

    private Task<HttpResponseMessage> RestoreAsync(TestApi api, string json) =>
        api.Client.PostAsync(RestoreUrl, new StringContent(json, Encoding.UTF8, "application/json"));

    private static async Task<JsonElement> JsonOf(HttpResponseMessage response, HttpStatusCode expected)
    {
        Assert.Equal(expected, response.StatusCode);
        Assert.StartsWith("application/json", response.Content.Headers.ContentType?.ToString());
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static async Task AssertError(HttpResponseMessage response, HttpStatusCode status, string message)
    {
        var body = await JsonOf(response, status);
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(message, body.GetProperty("error").GetString());
    }

    private async Task<string[]> ListedIds() =>
        (await JsonOf(await _api.Client.GetAsync("/api/recipes"), HttpStatusCode.OK))
            .GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("id").GetString()!).Order().ToArray();

    [Fact]
    public void The_infrastructure_registers_the_embedded_catalog_as_the_sample_source()
    {
        // TestApi swaps the source out, so the real registration is checked on its own.
        using var provider = new ServiceCollection().AddInfrastructure("unused.json").BuildServiceProvider();

        var source = Assert.IsType<SampleRecipeCatalog>(provider.GetRequiredService<ISampleRecipeSource>());
        Assert.Equal(7, source.ForUser(Me).Count);
    }

    [Fact]
    public async Task The_first_list_includes_the_samples_and_never_a_marker()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "mine", "Mine"));

        Assert.Equal(["mine", "seed-a", "seed-b"], await ListedIds());
        Assert.DoesNotContain("samples-marker", await (await _api.Client.GetAsync("/api/recipes")).Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task The_marker_id_is_not_a_recipe_route_can_reach()
    {
        await ListedIds();

        await AssertError(await _api.Client.GetAsync("/api/recipes/samples-marker"), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertError(await _api.Client.DeleteAsync("/api/recipes/samples-marker"), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertError(
            await _api.Client.PutAsync("/api/recipes/samples-marker", new StringContent("{\"title\":\"x\"}", Encoding.UTF8, "application/json")),
            HttpStatusCode.NotFound,
            "Recipe not found.");
        Assert.True(_api.Repository.HasSamplesMarker(Me));
    }

    [Fact]
    public async Task Restore_requires_sign_in()
    {
        using var anonymous = TestApi.Create("Production");

        await AssertError(await RestoreAsync(anonymous, "{\"mode\":\"reset\"}"), HttpStatusCode.Unauthorized, "Authentication required.");
        Assert.Empty(anonymous.Repository.All);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("{\"mode\":\"everything\"}")]
    [InlineData("{\"mode\":\"RESET\"}")]
    [InlineData("{\"mode\":1}")]
    [InlineData("{\"mode\":null}")]
    [InlineData("[\"reset\"]")]
    [InlineData("\"reset\"")]
    public async Task Restore_with_a_missing_or_unknown_mode_is_400_and_writes_nothing(string json)
    {
        await AssertError(await RestoreAsync(_api, json), HttpStatusCode.BadRequest, ModeMessage);
        Assert.Empty(_api.Repository.All);
        Assert.False(_api.Repository.HasSamplesMarker(Me));
    }

    [Fact]
    public async Task Restore_with_invalid_json_or_an_oversized_body_is_refused()
    {
        await AssertError(await RestoreAsync(_api, "{ nope"), HttpStatusCode.BadRequest, "Invalid JSON body.");
        var padded = "{\"mode\":\"reset\",\"pad\":\"" + new string('x', 1024) + "\"}";
        await AssertError(await RestoreAsync(_api, padded), HttpStatusCode.RequestEntityTooLarge, "Request body is larger than 1024 bytes.");
        Assert.Empty(_api.Repository.All);
    }

    [Fact]
    public async Task Restore_missing_returns_only_the_samples_that_were_re_added()
    {
        await ListedIds();
        Assert.Equal(HttpStatusCode.OK, (await _api.Client.DeleteAsync("/api/recipes/seed-b")).StatusCode);

        var body = await JsonOf(await RestoreAsync(_api, "{\"mode\":\"missing\"}"), HttpStatusCode.OK);

        Assert.Equal(["restoredCount", "recipes", "etags"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(1, body.GetProperty("restoredCount").GetInt32());
        var restored = Assert.Single(body.GetProperty("recipes").EnumerateArray());
        Assert.Equal(("seed-b", Me), (restored.GetProperty("id").GetString(), restored.GetProperty("userId").GetString()));
        Assert.Equal(["seed-a", "seed-b"], await ListedIds());
    }

    [Fact]
    public async Task Restore_reset_overwrites_edited_samples_and_leaves_the_users_own_recipes()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "mine", "Mine"));
        await ListedIds();
        Assert.Equal(
            HttpStatusCode.OK,
            (await _api.Client.PutAsync("/api/recipes/seed-a", new StringContent("{\"title\":\"Edited\"}", Encoding.UTF8, "application/json"))).StatusCode);

        var body = await JsonOf(await RestoreAsync(_api, "{\"mode\":\"reset\"}"), HttpStatusCode.OK);

        Assert.Equal(2, body.GetProperty("restoredCount").GetInt32());
        Assert.Equal("Sample A", (await _api.Repository.GetForUpdateAsync(Me, "seed-a", CancellationToken.None))!.Recipe.Title);
        Assert.Equal("Mine", (await _api.Repository.GetForUpdateAsync(Me, "mine", CancellationToken.None))!.Recipe.Title);
        Assert.Equal(["mine", "seed-a", "seed-b"], await ListedIds());
    }
}
