using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The per-user limit on the total size of the recipes over HTTP: a 422 with a message that says what
/// to do, on every write that would go past it, and everything else still works over the limit.
/// </summary>
public sealed class StorageLimitEndpointTests : IDisposable
{
    private const string Me = "local-dev-user";
    private const string LimitMessage = "You can keep up to 20 MB of recipes. Delete some or shorten the longest ones, then try again.";
    private static readonly string LongNotes = new('n', 50_000);

    private readonly TestApi _api = TestApi.LocalDev();

    public StorageLimitEndpointTests()
    {
        // Over the limit, as an account from before it could be.
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "huge") with { Notes = new string('x', RecipeStorageLimit.MaxBytesPerUser) });
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "long") with { Notes = LongNotes });
    }

    public void Dispose() => _api.Dispose();

    private Task<HttpResponseMessage> SendAsync(HttpMethod method, string url, object? body = null, string? key = null)
    {
        var request = new HttpRequestMessage(method, url);
        if (body is not null)
        {
            request.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
        }

        if (key is not null)
        {
            request.Headers.Add("Idempotency-Key", key);
        }

        return _api.Client.SendAsync(request);
    }

    private static async Task AssertRefused(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(LimitMessage, body.GetProperty("error").GetString());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("storage-limit-key-0001")]
    public async Task Adding_a_long_recipe_is_422_and_saves_nothing(string? key)
    {
        var recipe = new { title = "Long", notes = LongNotes };

        await AssertRefused(await SendAsync(HttpMethod.Post, "/api/recipes", recipe, key));
        await AssertRefused(await SendAsync(HttpMethod.Post, "/api/recipes/import", new object[] { new { title = "Short" }, recipe }, key));

        Assert.Equal(2, _api.Repository.All.Count);
        Assert.Empty(_api.IdempotencyStore.All);
        Assert.Empty(_api.ErrorLogs());
    }

    [Fact]
    public async Task Lengthening_a_long_recipe_is_422_and_shortening_it_is_saved()
    {
        await AssertRefused(await SendAsync(HttpMethod.Put, "/api/recipes/long", new { notes = LongNotes + "n" }));
        Assert.Equal(LongNotes, Stored("long").Notes);

        Assert.Equal(HttpStatusCode.OK, (await SendAsync(HttpMethod.Put, "/api/recipes/long", new { notes = LongNotes[1..] })).StatusCode);
        Assert.Equal(LongNotes[1..], Stored("long").Notes);
    }

    [Fact]
    public async Task Over_the_limit_recipes_can_still_be_read_and_deleted_which_makes_room()
    {
        Assert.Equal(HttpStatusCode.OK, (await SendAsync(HttpMethod.Get, "/api/recipes")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SendAsync(HttpMethod.Get, "/api/recipes?limit=50")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SendAsync(HttpMethod.Get, "/api/recipes/long")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SendAsync(HttpMethod.Delete, "/api/recipes/huge")).StatusCode);

        Assert.Equal(HttpStatusCode.Created, (await SendAsync(HttpMethod.Post, "/api/recipes", new { title = "Long", notes = LongNotes })).StatusCode);
    }

    private Recipe Stored(string id) => _api.Repository.All.Single(r => r.Id == id);
}
