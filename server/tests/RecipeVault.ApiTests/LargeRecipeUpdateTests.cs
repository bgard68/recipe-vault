using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using RecipeVault.Domain.Recipes;
using RecipeVault.WebApi.Http;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// A recipe an import could save can also be edited: PUT accepts a body as large as an import's.
/// Beyond that, and for text that grows too large once stored, it is a 413, never a 500.
/// </summary>
public sealed class LargeRecipeUpdateTests : IDisposable
{
    /// <summary>Non-ASCII text sent as it is, as a browser's JSON.stringify sends it.</summary>
    private static readonly JsonSerializerOptions AsBrowser = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    private Task<HttpResponseMessage> SendAsync(HttpMethod method, string url, object body) =>
        _api.Client.SendAsync(new HttpRequestMessage(method, url)
        {
            Content = new StringContent(JsonSerializer.Serialize(body, AsBrowser), Encoding.UTF8, "application/json"),
        });

    private static async Task<string?> ErrorOf(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString();

    [Fact]
    public async Task A_recipe_imported_with_the_longest_notes_can_be_edited()
    {
        var notes = new string('n', RecipeRules.MaxNotesLength);
        var imported = await SendAsync(HttpMethod.Post, "/api/recipes/import", new[] { new { title = "Big", notes } });
        Assert.Equal(HttpStatusCode.Created, imported.StatusCode);
        var id = Assert.Single(_api.Repository.All).Id;

        var updated = await SendAsync(HttpMethod.Put, $"/api/recipes/{id}", new { title = "Edited", notes });

        Assert.Equal(HttpStatusCode.OK, updated.StatusCode);
        var saved = Assert.Single(_api.Repository.All);
        Assert.Equal("Edited", saved.Title);
        Assert.Equal(notes, saved.Notes);
    }

    [Fact]
    public async Task An_update_over_one_mebibyte_is_413()
    {
        _api.Repository.Add(RecipeVault.Tests.InMemoryRecipeRepository.Sample("local-dev-user", "r-1"));

        var response = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", new { title = "T", notes = new string('n', 1024 * 1024) });

        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
        Assert.Equal("Request body is larger than 1048576 bytes.", await ErrorOf(response));
        Assert.Equal("Toast", Assert.Single(_api.Repository.All).Title);
    }

    /// <summary>
    /// Every field within its own limit and the body under 1 MiB (3 bytes a character), but over
    /// 1.8 MB as stored (6 bytes a character): Cosmos DB would refuse it, so it is refused first.
    /// </summary>
    [Fact]
    public async Task An_update_that_grows_too_large_once_stored_is_413_with_its_own_message()
    {
        _api.Repository.Add(RecipeVault.Tests.InMemoryRecipeRepository.Sample("local-dev-user", "r-1"));
        var body = new
        {
            title = "Edited",
            notes = new string('\u6599', RecipeRules.MaxNotesLength),
            steps = Enumerable.Repeat(new string('\u6599', RecipeRules.MaxStepLength), RecipeRules.MaxSteps),
        };
        Assert.True(JsonSerializer.SerializeToUtf8Bytes(body, AsBrowser).Length < 1024 * 1024);

        var response = await SendAsync(HttpMethod.Put, "/api/recipes/r-1", body);

        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
        Assert.Equal(StoreFailure.RecipeTooLargeMessage, await ErrorOf(response));
        Assert.Equal("Toast", Assert.Single(_api.Repository.All).Title);
        Assert.Empty(_api.ErrorLogs());
    }
}
