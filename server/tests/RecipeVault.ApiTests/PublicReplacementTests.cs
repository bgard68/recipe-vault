using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using RecipeVault.WebApi.Endpoints;
using Xunit;
using static RecipeVault.ApiTests.PublishingApi;

namespace RecipeVault.ApiTests;

/// <summary>
/// What a visitor of the demo and a new account get when the owner's recipes stand for the app's: replaced
/// only while the owner's is public, hidden only by the owner's own "off", and nothing private in between.
/// </summary>
public sealed class PublicReplacementTests
{
    private const string Chili = "seed-chili";
    private const string Nothing = """{"recipes":[]}""";

    private static StringContent Json(string body) => new(body, Encoding.UTF8, "application/json");

    private static async Task Change(PublishingApi site, string fields, string builtInId = Chili)
    {
        var response = await site.Send(
            HttpMethod.Put, "/api/publications/built-ins", Owner, Json($$"""{"changes":[{"builtInId":"{{builtInId}}",{{fields}}}]}"""));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    private static async Task<string> Public(PublishingApi site)
    {
        var response = await site.Get(PublicList);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadAsStringAsync();
    }

    /// <summary>The owner's "r-1" stands for the app's chili and is in the demo.</summary>
    private static async Task<PublishingApi> Replaced(string body = DemoOnly)
    {
        var site = new PublishingApi();
        await Change(site, "\"recipeId\":\"r-1\"");
        await site.Publish(body);
        return site;
    }

    private static async Task<List<string?>> IdsOf(PublishingApi site, string user)
    {
        var body = await (await site.Get("/api/recipes", user)).Content.ReadFromJsonAsync<JsonElement>();
        return body.GetProperty("recipes").EnumerateArray().Select(r => r.GetProperty("id").GetString()).ToList();
    }

    [Fact]
    public async Task A_linked_recipe_says_what_it_replaces_and_nothing_private()
    {
        using var site = await Replaced();

        var recipe = Assert.Single(await site.PublicRecipes());

        Assert.Equal(
            ["id", "inDemo", "title", "description", "category", "difficulty", "prepTime", "cookTime", "servings", "tags", "ingredients", "steps", "notes", "replaces"],
            Names(recipe));
        Assert.Equal(Chili, recipe.GetProperty("replaces").GetString());
        var raw = await Public(site);
        Assert.DoesNotContain("hidden", raw, StringComparison.Ordinal);
        foreach (var hidden in new[] { Owner, "r-1", "recipeId", "ownerId", "keepBoth", "copiedPhoto" })
        {
            Assert.DoesNotContain(hidden, raw, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task The_apps_photo_is_said_and_no_photo_of_the_owners_goes_with_it()
    {
        using var site = new PublishingApi();
        var hash = await site.SavePhoto(1);
        await Change(site, $"\"recipeId\":\"r-1\",\"copiedPhoto\":\"{hash}\"");
        await site.Publish("""{"inDemo":true,"forNewAccounts":false,"notes":null,"photo":null,"appPhoto":true}""");

        var recipe = Assert.Single(await site.PublicRecipes());

        Assert.True(recipe.GetProperty("appPhoto").GetBoolean());
        Assert.False(recipe.TryGetProperty("photo", out _));
        Assert.Equal(HttpStatusCode.NotFound, (await site.Get("/api/public/photos/" + hash)).StatusCode);
    }

    /// <summary>It replaces nothing in the demo, so the photo's recipe is said by itself.</summary>
    [Fact]
    public async Task A_recipe_only_for_new_accounts_says_whose_photo_it_has()
    {
        using var site = new PublishingApi();
        var hash = await site.SavePhoto(1);
        await Change(site, $"\"recipeId\":\"r-1\",\"copiedPhoto\":\"{hash}\"");
        await site.Publish("""{"inDemo":false,"forNewAccounts":true,"notes":null,"photo":null,"appPhoto":true}""");

        var recipe = Assert.Single(await site.PublicRecipes());

        Assert.True(recipe.GetProperty("appPhoto").GetBoolean());
        Assert.Equal(Chili, recipe.GetProperty("appPhotoOf").GetString());
        Assert.False(recipe.TryGetProperty("replaces", out _));
    }

    [Fact]
    public async Task A_hidden_recipe_with_the_apps_photo_is_not_in_the_answer()
    {
        using var site = new PublishingApi();
        var hash = await site.SavePhoto(1);
        await Change(site, $"\"recipeId\":\"r-1\",\"copiedPhoto\":\"{hash}\"");
        await site.Publish("""{"inDemo":true,"forNewAccounts":false,"notes":null,"photo":null,"appPhoto":true}""");
        Assert.False(Assert.Single(await site.PublicRecipes()).TryGetProperty("appPhotoOf", out _));

        await Change(site, "\"hidden\":true");

        Assert.Equal("""{"recipes":[],"hidden":["seed-chili"]}""", await Public(site));
    }

    /// <summary>An unedited copy is never published, and costs nothing.</summary>
    [Fact]
    public async Task A_link_without_a_publication_says_nothing()
    {
        using var site = new PublishingApi();
        await Change(site, "\"recipeId\":\"r-1\"");

        Assert.Equal(Nothing, await Public(site));
    }

    [Theory]
    [InlineData("DELETE", "/api/recipes/r-1/publication")]
    [InlineData("DELETE", "/api/recipes/r-1")]
    [InlineData("DELETE", "/api/recipes/r-1?undo=true")]
    [InlineData("DELETE", "/api/me/data")]
    public async Task The_apps_version_is_back_once_the_owners_is_gone(string method, string url)
    {
        using var site = await Replaced();

        var response = await site.Send(
            new HttpMethod(method), url, Owner, headers: h => h.Add(AccountEndpoints.ConfirmHeader, AccountEndpoints.ConfirmValue));

        Assert.True(response.IsSuccessStatusCode);
        Assert.Equal(Nothing, await Public(site));
    }

    [Fact]
    public async Task A_restored_recipe_is_still_linked_but_not_public_until_the_owner_says_so()
    {
        using var site = await Replaced();
        var deleted = await (await site.Send(HttpMethod.Delete, "/api/recipes/r-1?undo=true", Owner)).Content.ReadFromJsonAsync<JsonElement>();

        var restored = await site.Send(
            HttpMethod.Post, $"/api/deleted-recipes/{deleted.GetProperty("deletedId").GetString()}/restore", Owner, Json("{}"));

        Assert.Equal(HttpStatusCode.OK, restored.StatusCode);
        Assert.Equal(Nothing, await Public(site));
        await site.Publish();
        Assert.Equal(Chili, Assert.Single(await site.PublicRecipes()).GetProperty("replaces").GetString());
    }

    [Fact]
    public async Task Off_hides_the_apps_recipe_without_a_copy_and_outlives_one()
    {
        using var site = new PublishingApi();
        await Change(site, "\"hidden\":true", "seed-apple");
        Assert.Equal("""{"recipes":[],"hidden":["seed-apple"]}""", await Public(site));

        await Change(site, "\"recipeId\":\"r-1\"");
        var hash = await site.SavePhoto(1);
        await site.Publish(WithPhoto(hash));
        Assert.Equal(HttpStatusCode.OK, (await site.Get("/api/public/photos/" + hash)).StatusCode);
        await Change(site, "\"hidden\":true");

        const string both = """{"recipes":[],"hidden":["seed-apple","seed-chili"]}""";
        Assert.Equal(both, await Public(site));
        Assert.Equal(HttpStatusCode.NotFound, (await site.Get("/api/public/photos/" + hash)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await site.Send(HttpMethod.Delete, "/api/recipes/r-1", Owner)).StatusCode);
        Assert.Equal(both, await Public(site));

        await Change(site, "\"hidden\":false");
        await Change(site, "\"hidden\":false", "seed-apple");
        Assert.Equal(Nothing, await Public(site));
    }

    [Fact]
    public async Task Publishing_a_hidden_recipe_turns_it_on_and_a_failure_in_between_shows_nothing()
    {
        using var site = await Replaced();
        await Change(site, "\"hidden\":true");
        const string hidden = """{"recipes":[],"hidden":["seed-chili"]}""";
        site.Api.LinkStore.Before = name => name == InMemoryBuiltInLinkStore.Save
            ? throw new RecipeStoreException(RecipeStoreFailureKind.Throttled, null, null, new TimeoutException())
            : Task.CompletedTask;

        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await site.Put(DemoOnly)).StatusCode);
        Assert.Equal(hidden, await Public(site));

        site.Api.LinkStore.Before = null;
        await site.Publish();
        Assert.Equal(Chili, Assert.Single(await site.PublicRecipes()).GetProperty("replaces").GetString());
        Assert.DoesNotContain("hidden", await Public(site), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_change_is_seen_at_once_by_a_visitor_who_asks_with_the_old_tag()
    {
        using var site = await Replaced();
        var old = (await site.Get(PublicList)).Headers.ETag!;
        Task<HttpResponseMessage> Again() => site.Send(HttpMethod.Get, PublicList, headers: h => h.IfNoneMatch.Add(new EntityTagHeaderValue(old.Tag)));
        Assert.Equal(HttpStatusCode.NotModified, (await Again()).StatusCode);

        await Change(site, "\"hidden\":true");

        Assert.Equal(HttpStatusCode.OK, (await Again()).StatusCode);
    }

    /// <summary>Left from before the setting named this owner: it counts as empty, and the first change replaces it whole.</summary>
    [Fact]
    public async Task Links_of_another_account_hide_nothing_and_are_not_shown_to_the_owner()
    {
        using var site = new PublishingApi();
        Assert.True(await site.Api.LinkStore.TrySaveAsync(
            new BuiltInLinks(Other, new Dictionary<string, BuiltInLink> { ["seed-apple"] = new("SECRET", true, null, []) }),
            replaces: null,
            CancellationToken.None));

        Assert.Equal(Nothing, await Public(site));
        var listed = await (await site.Get("/api/publications", Owner)).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(0, listed.GetProperty("builtIns").GetArrayLength());

        await Change(site, "\"hidden\":true");
        Assert.Equal(Owner, site.Api.LinkStore.Stored!.OwnerId);
        Assert.Equal([Chili], site.Api.LinkStore.Stored.Links.Keys);
    }

    [Theory]
    [InlineData("", "delete-all-my-recipes", false)]
    [InlineData("?parts=recipes", "delete-chosen-data", false)]
    [InlineData("?parts=mealPlan", "delete-chosen-data", true)]
    public async Task Delete_my_data_with_the_recipes_forgets_the_links_too(string query, string confirm, bool stays)
    {
        using var site = await Replaced();
        await Change(site, "\"hidden\":true", "seed-apple");

        Assert.Equal(
            HttpStatusCode.OK,
            (await site.Send(HttpMethod.Delete, "/api/me/data" + query, Other, headers: h => h.Add(AccountEndpoints.ConfirmHeader, confirm))).StatusCode);
        Assert.NotNull(site.Api.LinkStore.Stored);

        Assert.Equal(
            HttpStatusCode.OK,
            (await site.Send(HttpMethod.Delete, "/api/me/data" + query, Owner, headers: h => h.Add(AccountEndpoints.ConfirmHeader, confirm))).StatusCode);
        Assert.Equal(stays, site.Api.LinkStore.Stored is not null);
        Assert.Equal(stays, await Public(site) != Nothing);
    }

    [Fact]
    public async Task A_new_account_gets_the_owners_version_of_a_starter_under_the_starters_id_also_when_it_is_off()
    {
        using var site = new PublishingApi();
        site.Api.Samples.Originals = [SampleOf("template", Chili, "Chili"), SampleOf("template", "seed-apple", "Apple pie")];
        await Change(site, "\"recipeId\":\"r-1\"");
        await site.Publish("""{"inDemo":true,"forNewAccounts":true,"notes":null,"photo":null}""");
        await Change(site, "\"hidden\":true");

        Assert.Equal(["seed-apple", Chili], (await IdsOf(site, Other)).Order(StringComparer.Ordinal));
        Assert.Equal("Toast", site.Api.Repository.All.Single(r => r.UserId == Other && r.Id == Chili).Title);

        // Not in the demo, and no stand-in for anything there.
        var given = Assert.Single(await site.PublicRecipes());
        Assert.False(given.GetProperty("inDemo").GetBoolean());
        Assert.False(given.TryGetProperty("replaces", out _));
    }
}
