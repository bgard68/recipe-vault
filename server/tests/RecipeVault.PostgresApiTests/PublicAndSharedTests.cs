using System.Net;
using System.Text.Json;
using Xunit;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>What people without a sign-in can read: a shared link, and what the site's owner made public.</summary>
public sealed class PublicAndSharedTests : IAsyncLifetime
{
    private TestDatabase _database = null!;
    private PostgresApi _api = null!;

    public async Task InitializeAsync()
    {
        _database = await TestDatabase.CreateAsync();
        _api = await StartAsync(_database);
    }

    public async Task DisposeAsync()
    {
        _api.AssertLogsTellNothing();
        _api.Dispose();
        await _database.DisposeAsync();
    }

    private async Task<string> ShareAsync(string id, string user = Alice)
    {
        using var response = await _api.SendAsync("POST", $"/api/recipes/{id}/share", user);
        return (await response.JsonAsync()).Text("token");
    }

    private Task<HttpResponseMessage> OpenAsync(string token) =>
        _api.SendAsync("POST", "/api/shared", json: JsonSerializer.Serialize(new { token }));

    private async Task<List<JsonElement>> PublicAsync() =>
        [.. (await _api.GetAsync("/api/public/recipes")).GetProperty("recipes").EnumerateArray()];

    [Fact]
    public async Task A_link_works_without_a_sign_in_until_its_recipe_is_deleted_and_stays_dead_after_a_restore()
    {
        var (id, _) = await _api.CreateAsync(Alice);
        var token = await ShareAsync(id);
        using (var opened = await OpenAsync(token))
        {
            var text = (await opened.JsonAsync()).GetRawText();
            Assert.Contains("SECRET-TITLE", text, StringComparison.Ordinal);
            Assert.DoesNotContain("SECRET-NOTES", text, StringComparison.Ordinal);
            Assert.DoesNotContain(Alice, text, StringComparison.Ordinal);
        }

        using var deleted = await _api.SendAsync("DELETE", $"/api/recipes/{id}?undo=true", Alice);
        var deletedId = (await deleted.JsonAsync()).Text("deletedId");
        await (await OpenAsync(token)).AssertStatusAsync(HttpStatusCode.NotFound);

        (await _api.SendAsync("POST", $"/api/deleted-recipes/{deletedId}/restore", Alice, "{}")).EnsureSuccessStatusCode();
        await (await OpenAsync(token)).AssertStatusAsync(HttpStatusCode.NotFound);
        Assert.False((await _api.GetAsync($"/api/recipes/{id}/share", Alice)).GetProperty("shared").GetBoolean());
    }

    [Fact]
    public async Task A_link_ends_when_it_is_turned_off_or_replaced_or_all_are()
    {
        var (id, _) = await _api.CreateAsync(Alice);
        var (bobs, _) = await _api.CreateAsync(Bob);
        var first = await ShareAsync(id);
        var second = await ShareAsync(id);
        var others = await ShareAsync(bobs, Bob);
        await (await OpenAsync(first)).AssertStatusAsync(HttpStatusCode.NotFound);
        await (await OpenAsync(second)).AssertStatusAsync(HttpStatusCode.OK);

        await (await _api.SendAsync("DELETE", $"/api/recipes/{id}/share", Alice)).AssertStatusAsync(HttpStatusCode.NoContent);
        await (await OpenAsync(second)).AssertStatusAsync(HttpStatusCode.NotFound);

        var third = await ShareAsync(id);
        await (await _api.SendAsync("DELETE", "/api/shares", Alice)).AssertStatusAsync(HttpStatusCode.NoContent);
        await (await OpenAsync(third)).AssertStatusAsync(HttpStatusCode.NotFound);
        await (await OpenAsync(others)).AssertStatusAsync(HttpStatusCode.OK);
    }

    [Fact]
    public async Task A_recipe_is_public_as_its_owner_chose_and_gone_with_the_recipe()
    {
        var (id, _) = await _api.CreateAsync(Owner);
        using var saved = await _api.SendAsync("PUT", $"/api/recipes/{id}/photo", Owner, photo: Photo());
        var hash = (await saved.JsonAsync()).Text("photo");

        using var published = await _api.SendAsync(
            "PUT", $"/api/recipes/{id}/publication", Owner, $$"""{"inDemo":true,"forNewAccounts":false,"notes":null,"photo":"{{hash}}"}""");
        await published.AssertStatusAsync(HttpStatusCode.OK);

        var recipe = Assert.Single(await PublicAsync());
        Assert.Equal("SECRET-TITLE", recipe.Text("title"));
        Assert.DoesNotContain("SECRET-NOTES", recipe.GetRawText(), StringComparison.Ordinal);
        Assert.DoesNotContain(Owner, recipe.GetRawText(), StringComparison.Ordinal);
        using var photo = await _api.SendAsync("GET", $"/api/public/photos/{hash}");
        Assert.Equal(Photo(), await photo.Content.ReadAsByteArrayAsync());
        Assert.Single((await _api.GetAsync("/api/publications", Owner)).GetProperty("publications").EnumerateArray());

        (await _api.SendAsync("DELETE", $"/api/recipes/{id}", Owner)).EnsureSuccessStatusCode();
        Assert.Empty(await PublicAsync());
        await _api.GetAsync($"/api/public/photos/{hash}", status: HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Places_can_change_and_a_publication_can_be_taken_back()
    {
        var (id, _) = await _api.CreateAsync(Owner);
        var url = $"/api/recipes/{id}/publication";
        (await _api.SendAsync("PUT", url, Owner, """{"inDemo":true,"forNewAccounts":false,"notes":"SECRET-NOTES","photo":null}""")).EnsureSuccessStatusCode();
        using var moved = await _api.SendAsync("PUT", url + "/places", Owner, """{"inDemo":false,"forNewAccounts":true}""");
        await moved.AssertStatusAsync(HttpStatusCode.OK);

        // Alice is new, so she gets a copy beside the app's own samples; the owner does not.
        var titles = await _api.TitlesAsync(Alice);
        Assert.Equal(8, titles.Length);
        Assert.Single(titles, "SECRET-TITLE");

        await (await _api.SendAsync("DELETE", url, Owner)).AssertStatusAsync(HttpStatusCode.NoContent);
        Assert.Empty(await PublicAsync());
        Assert.Equal(7, (await _api.TitlesAsync(Bob)).Length);
    }

    [Fact]
    public async Task The_owners_recipe_stands_for_one_of_the_apps_until_it_is_turned_off()
    {
        var (id, _) = await _api.CreateAsync(Owner);
        (await _api.SendAsync(
            "PUT", $"/api/recipes/{id}/publication", Owner, """{"inDemo":true,"forNewAccounts":true,"notes":null,"photo":null}""")).EnsureSuccessStatusCode();

        using var linked = await ChangeAsync($$"""{"builtInId":"seed-shakshuka","recipeId":"{{id}}"}""");
        var link = Assert.Single((await linked.JsonAsync()).GetProperty("builtIns").EnumerateArray());
        Assert.Equal(("seed-shakshuka", id), (link.Text("builtInId"), link.Text("recipeId")));

        // A new account gets it instead of the app's, under the app's id: seven, not eight.
        var recipes = (await _api.GetAsync("/api/recipes", Alice)).GetProperty("recipes").EnumerateArray().ToList();
        Assert.Equal(7, recipes.Count);
        Assert.Equal("SECRET-TITLE", recipes.Single(r => r.Text("id") == "seed-shakshuka").Text("title"));

        (await ChangeAsync("""{"builtInId":"seed-shakshuka","hidden":true}""")).EnsureSuccessStatusCode();
        var shown = await _api.GetAsync("/api/public/recipes");
        Assert.Equal(["seed-shakshuka"], shown.GetProperty("hidden").EnumerateArray().Select(h => h.GetString()));

        (await ChangeAsync("""{"builtInId":"seed-shakshuka","recipeId":null,"hidden":false}""")).EnsureSuccessStatusCode();
        Assert.False((await _api.GetAsync("/api/public/recipes")).TryGetProperty("hidden", out _));

        Task<HttpResponseMessage> ChangeAsync(string change) =>
            _api.SendAsync("PUT", "/api/publications/built-ins", Owner, $$"""{"changes":[{{change}}]}""");
    }
}
