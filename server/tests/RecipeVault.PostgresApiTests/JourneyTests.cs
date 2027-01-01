using System.Net;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using Xunit;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>What one user does with recipes, from the first visit to "Delete my data", each step seen by the next.</summary>
public sealed class JourneyTests : IAsyncLifetime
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

    private async Task<List<string>> IdsAsync(string user = Alice) =>
        [.. (await _api.GetAsync("/api/recipes", user)).GetProperty("recipes").EnumerateArray().Select(r => r.Text("id"))];

    private async Task<List<JsonElement>> DeletedAsync(string user = Alice) =>
        [.. (await _api.GetAsync("/api/deleted-recipes", user)).GetProperty("recipes").EnumerateArray()];

    /// <summary>Every store was resolved when the app started, or it would not have; each is used once here.</summary>
    [Fact]
    public async Task The_app_starts_on_PostgreSQL_and_says_so()
    {
        var health = await _api.GetAsync("/api/health");
        Assert.Equal(("ok", "postgres"), (health.Text("status"), health.Text("storage")));
        Assert.Equal("postgres", (await _api.GetAsync("/api/auth/status")).Text("storage"));
        Assert.Equal("postgres", (await _api.GetAsync("/api/recipes", Alice)).Text("storage"));

        foreach (var url in new[] { "/api/recipes?limit=2", "/api/meal-plan", "/api/shopping-list", "/api/deleted-recipes" })
        {
            await _api.GetAsync(url, Alice);
        }

        await _api.GetAsync("/api/publications", Owner);
        await _api.GetAsync("/api/public/recipes");
        Assert.DoesNotContain(_api.Logs, r => r.Level >= Microsoft.Extensions.Logging.LogLevel.Warning);
    }

    [Fact]
    public async Task A_first_visit_gives_the_samples_once_and_those_deleted_stay_away()
    {
        var first = await IdsAsync();
        Assert.Equal(7, first.Count);
        Assert.All(first, id => Assert.StartsWith("seed-", id, StringComparison.Ordinal));

        foreach (var id in first)
        {
            (await _api.SendAsync("DELETE", $"/api/recipes/{id}", Alice)).EnsureSuccessStatusCode();
        }

        Assert.Empty(await IdsAsync());

        using var restored = await _api.SendAsync("POST", "/api/recipes/samples/restore", Alice, """{"mode":"missing"}""");
        Assert.Equal(7, (await restored.JsonAsync()).GetProperty("restoredCount").GetInt32());
        Assert.Equal(first.Order(), (await IdsAsync()).Order());
    }

    [Fact]
    public async Task Save_edit_and_a_412_for_who_edits_an_old_version()
    {
        var (id, first) = await _api.CreateAsync(Alice);
        using var read = await _api.SendAsync("GET", $"/api/recipes/{id}", Alice);
        Assert.Equal(first, read.ETag());
        Assert.Equal("SECRET-NOTES", (await read.JsonAsync()).Text("notes"));

        using var edited = await _api.SendAsync("PUT", $"/api/recipes/{id}", Alice, RecipeJson("SECRET-SECOND"), ifMatch: first);
        Assert.Equal("SECRET-SECOND", (await edited.JsonAsync()).Text("title"));
        var second = edited.ETag();
        Assert.NotEqual(first, second);

        using var late = await _api.SendAsync("PUT", $"/api/recipes/{id}", Alice, RecipeJson("SECRET-LATE"), ifMatch: first);
        await late.AssertStatusAsync(HttpStatusCode.PreconditionFailed);
        Assert.Equal(second, late.ETag());

        using var lateDelete = await _api.SendAsync("DELETE", $"/api/recipes/{id}", Alice, ifMatch: first);
        await lateDelete.AssertStatusAsync(HttpStatusCode.PreconditionFailed);

        var list = await _api.GetAsync("/api/recipes", Alice);
        Assert.Equal(second, list.GetProperty("etags").Text(id));
        Assert.Equal("SECRET-SECOND", (await _api.GetAsync($"/api/recipes/{id}", Alice)).Text("title"));
    }

    [Fact]
    public async Task Pages_follow_each_other_without_a_gap_or_a_repeat()
    {
        for (var i = 0; i < 4; i++)
        {
            await _api.CreateAsync(Alice, $"SECRET-{i}");
        }

        var whole = await IdsAsync();
        var paged = new List<string>();
        string? token = null;
        for (var pages = 1; pages <= 4; pages++)
        {
            var page = await _api.GetAsync($"/api/recipes?limit=3{(token is null ? "" : $"&continuation={Uri.EscapeDataString(token)}")}", Alice);
            paged.AddRange(page.GetProperty("recipes").EnumerateArray().Select(r => r.Text("id")));
            token = page.GetProperty("continuationToken").GetString();
            Assert.Equal(pages == 4, token is null);
        }

        Assert.Equal(whole, paged);
        Assert.Equal(11, whole.Count);
    }

    /// <summary>The 20 MB of one user, in recipes as large as the store takes.</summary>
    [Fact]
    public async Task Over_the_storage_limit_a_long_recipe_is_a_422_until_something_is_deleted()
    {
        var store = _api.Services.GetRequiredService<IRecipeRepository>();
        for (var i = 0; i < 12; i++)
        {
            await store.UpsertAsync(InMemoryRecipeRepository.Sample(Alice, $"large-{i}") with { Notes = new string('x', 1_700_000) }, CancellationToken.None);
        }

        var longOne = JsonSerializer.Serialize(new { title = "SECRET-LONG", notes = new string('n', 50_000) });
        var before = await _database.EverythingButAsync(Bob);

        using var refused = await _api.SendAsync("POST", "/api/recipes", Alice, longOne, key: "storage-limit-key-1");

        Assert.StartsWith("You can keep up to 20 MB of recipes.", (await refused.JsonAsync(HttpStatusCode.UnprocessableEntity)).Text("error"), StringComparison.Ordinal);
        Assert.Equal(before, await _database.EverythingButAsync(Bob));

        (await _api.SendAsync("DELETE", "/api/recipes/large-0", Alice)).EnsureSuccessStatusCode();
        using var saved = await _api.SendAsync("POST", "/api/recipes", Alice, longOne, key: "storage-limit-key-1");
        await saved.AssertStatusAsync(HttpStatusCode.Created);
    }

    [Fact]
    public async Task A_deleted_recipe_comes_back_with_its_photo_and_can_be_erased_for_good()
    {
        var (id, _) = await _api.CreateAsync(Alice);
        (await _api.SendAsync("PUT", $"/api/recipes/{id}/photo", Alice, photo: Photo())).EnsureSuccessStatusCode();

        using var deleted = await _api.SendAsync("DELETE", $"/api/recipes/{id}?undo=true", Alice);
        var deletedId = (await deleted.JsonAsync()).Text("deletedId");
        await _api.GetAsync($"/api/recipes/{id}", Alice, HttpStatusCode.NotFound);
        await _api.GetAsync($"/api/recipes/{id}/photo", Alice, HttpStatusCode.NotFound);
        var kept = Assert.Single(await DeletedAsync());
        Assert.Equal((deletedId, id, "SECRET-TITLE"), (kept.Text("deletedId"), kept.Text("recipeId"), kept.Text("title")));
        Assert.Equal(30, kept.GetProperty("daysLeft").GetInt32());

        // Sent twice, as after a lost answer: one recipe, and the same answer.
        for (var i = 0; i < 2; i++)
        {
            using var restored = await _api.SendAsync("POST", $"/api/deleted-recipes/{deletedId}/restore", Alice, "{}");
            var body = await restored.JsonAsync();
            Assert.Equal(id, body.GetProperty("recipe").Text("id"));
            Assert.False(body.GetProperty("newId").GetBoolean());
        }

        Assert.Empty(await DeletedAsync());
        using var photo = await _api.SendAsync("GET", $"/api/recipes/{id}/photo", Alice);
        Assert.Equal(Photo(), await photo.Content.ReadAsByteArrayAsync());

        using var again = await _api.SendAsync("DELETE", $"/api/recipes/{id}?undo=true", Alice);
        var second = (await again.JsonAsync()).Text("deletedId");
        await (await _api.SendAsync("DELETE", $"/api/deleted-recipes/{second}", Alice)).AssertStatusAsync(HttpStatusCode.NoContent);
        await (await _api.SendAsync("POST", $"/api/deleted-recipes/{second}/restore", Alice, "{}")).AssertStatusAsync(HttpStatusCode.NotFound);
        Assert.Equal(0, await _database.ValueAsync<long>("SELECT count(*) FROM recipevault.documents WHERE data IS NOT NULL"));
    }

    [Fact]
    public async Task A_photo_is_saved_read_replaced_and_removed_with_the_recipes_version()
    {
        var (id, created) = await _api.CreateAsync(Alice);
        var large = Photo(2, bytes: 90_000);

        using var saved = await _api.SendAsync("PUT", $"/api/recipes/{id}/photo", Alice, photo: Photo());
        var hash = (await saved.JsonAsync()).Text("photo");
        Assert.NotEqual(created, saved.ETag());

        using var read = await _api.SendAsync("GET", $"/api/recipes/{id}/photo", Alice);
        Assert.Equal($"\"{hash}\"", read.ETag());
        Assert.Equal(Photo(), await read.Content.ReadAsByteArrayAsync());

        (await _api.SendAsync("PUT", $"/api/recipes/{id}/photo", Alice, photo: large)).EnsureSuccessStatusCode();
        using var replaced = await _api.SendAsync("GET", $"/api/recipes/{id}/photo", Alice);
        Assert.Equal(large, await replaced.Content.ReadAsByteArrayAsync());

        using var removed = await _api.SendAsync("DELETE", $"/api/recipes/{id}/photo", Alice);
        Assert.False((await removed.JsonAsync()).TryGetProperty("photo", out _));
        await _api.GetAsync($"/api/recipes/{id}/photo", Alice, HttpStatusCode.NotFound);
        Assert.Equal(0, await _database.ValueAsync<long>("SELECT count(*) FROM recipevault.documents WHERE data IS NOT NULL"));
    }

    [Theory]
    [InlineData("/api/meal-plan", Plan, "SECRET-PLAN")]
    [InlineData("/api/shopping-list", Shopping, "SECRET-ITEM")]
    public async Task The_meal_plan_and_the_shopping_list_are_saved_by_version(string url, string content, string text)
    {
        using var nothing = await _api.SendAsync("GET", url, Alice);
        Assert.Equal("\"none\"", nothing.ETag());

        using var first = await _api.SendAsync("PUT", url, Alice, content, ifMatch: "\"none\"");
        await first.AssertStatusAsync(HttpStatusCode.OK);
        using var second = await _api.SendAsync("PUT", url, Alice, content, ifMatch: first.ETag());
        await second.AssertStatusAsync(HttpStatusCode.OK);

        using var outdated = await _api.SendAsync("PUT", url, Alice, content, ifMatch: first.ETag());
        await outdated.AssertStatusAsync(HttpStatusCode.PreconditionFailed);
        using var notTheFirst = await _api.SendAsync("PUT", url, Alice, content, ifMatch: "\"none\"");
        await notTheFirst.AssertStatusAsync(HttpStatusCode.PreconditionFailed);

        using var read = await _api.SendAsync("GET", url, Alice);
        Assert.Equal(second.ETag(), read.ETag());
        Assert.Contains(text, await read.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    /// <summary>A backup is a file the web app makes of the list and sends to the import.</summary>
    [Fact]
    public async Task A_backup_can_be_imported_into_another_account()
    {
        await _api.CreateAsync(Alice, "SECRET-ÄÖ-🍲");
        var backup = JsonSerializer.Serialize(new { recipes = (await _api.GetAsync("/api/recipes", Alice)).GetProperty("recipes") });

        using var imported = await _api.SendAsync("POST", "/api/recipes/import", Bob, backup, key: "backup-import-key-1");
        Assert.Equal(8, (await imported.JsonAsync(HttpStatusCode.Created)).GetProperty("importedCount").GetInt32());

        // Bob's own samples come with his first list, beside what he imported.
        var titles = await _api.TitlesAsync(Bob);
        Assert.Equal(15, titles.Length);
        Assert.Single(titles, "SECRET-ÄÖ-🍲");
        Assert.Equal(8, (await _api.TitlesAsync(Alice)).Length);
    }

    [Fact]
    public async Task The_same_key_again_answers_with_the_first_result_and_saves_nothing_more()
    {
        const string key = "the-same-key-0001";
        using var first = await _api.SendAsync("POST", "/api/recipes", Alice, RecipeJson("SECRET-ONCE"), key: key);
        using var second = await _api.SendAsync("POST", "/api/recipes", Alice, RecipeJson("SECRET-ONCE"), key: key);
        Assert.False(first.Headers.Contains("Idempotent-Replayed"));
        Assert.Equal("true", Assert.Single(second.Headers.GetValues("Idempotent-Replayed")));
        Assert.Equal(first.ETag(), second.ETag());
        Assert.Equal((await first.JsonAsync(HttpStatusCode.Created)).GetRawText(), (await second.JsonAsync(HttpStatusCode.Created)).GetRawText());

        using var other = await _api.SendAsync("POST", "/api/recipes", Alice, RecipeJson("SECRET-OTHER"), key: key);
        await other.AssertStatusAsync(HttpStatusCode.UnprocessableEntity);

        // Somebody else's same key is another key.
        using var bobs = await _api.SendAsync("POST", "/api/recipes", Bob, RecipeJson("SECRET-ONCE"), key: key);
        Assert.False(bobs.Headers.Contains("Idempotent-Replayed"));
        await bobs.AssertStatusAsync(HttpStatusCode.Created);
        Assert.Single(await _api.TitlesAsync(Alice), "SECRET-ONCE");
    }

    private async Task<string> FillAsync(string user)
    {
        await IdsAsync(user);
        var (id, _) = await _api.CreateAsync(user);
        (await _api.SendAsync("PUT", $"/api/recipes/{id}/photo", user, photo: Photo())).EnsureSuccessStatusCode();
        (await _api.SendAsync("POST", $"/api/recipes/{id}/share", user)).EnsureSuccessStatusCode();
        var (gone, _) = await _api.CreateAsync(user, "SECRET-GONE");
        (await _api.SendAsync("DELETE", $"/api/recipes/{gone}?undo=true", user)).EnsureSuccessStatusCode();
        (await _api.SendAsync("PUT", "/api/meal-plan", user, Plan, ifMatch: "\"none\"")).EnsureSuccessStatusCode();
        (await _api.SendAsync("PUT", "/api/shopping-list", user, Shopping, ifMatch: "\"none\"")).EnsureSuccessStatusCode();
        return id;
    }

    [Theory]
    [InlineData("?parts=recipes", DeleteChosen, 8, false, true, true)]
    [InlineData("?parts=mealPlan", DeleteChosen, 0, true, false, true)]
    [InlineData("?parts=shoppingList", DeleteChosen, 0, true, true, false)]
    [InlineData("?parts=recipes,mealPlan,shoppingList", DeleteChosen, 8, false, false, false)]
    [InlineData("", DeleteRecipes, 8, false, true, true)]
    public async Task Delete_my_data_deletes_what_was_chosen_of_this_user_alone(
        string parts, string confirm, int count, bool recipesStay, bool planStays, bool listStays)
    {
        await FillAsync(Alice);
        await FillAsync(Bob);
        var others = await _database.EverythingButAsync(Alice);

        using var deleted = await _api.SendAsync("DELETE", "/api/me/data" + parts, Alice, confirm: confirm);

        Assert.Equal(count, (await deleted.JsonAsync()).GetProperty("deletedCount").GetInt32());
        Assert.Equal(recipesStay ? 8 : 0, (await IdsAsync()).Count);
        Assert.Equal(recipesStay ? 1 : 0, (await DeletedAsync()).Count);
        using var plan = await _api.SendAsync("GET", "/api/meal-plan", Alice);
        using var list = await _api.SendAsync("GET", "/api/shopping-list", Alice);
        Assert.Equal((planStays, listStays), (plan.ETag() != "\"none\"", list.ETag() != "\"none\""));

        // Of the others only the lookup of Alice's ended link may be gone.
        var left = (await _database.EverythingButAsync(Alice)).Split('\n');
        var before = others.Split('\n');
        Assert.Empty(left.Except(before));
        Assert.Equal(recipesStay ? 0 : 1, before.Except(left).Count());
        Assert.All(before.Except(left), row => Assert.Contains(Alice, row, StringComparison.Ordinal));
    }

    [Fact]
    public async Task Nothing_of_a_user_who_deleted_everything_is_left_but_the_mark_that_they_had_the_samples()
    {
        await FillAsync(Alice);

        (await _api.SendAsync("DELETE", "/api/me/data?parts=recipes,mealPlan,shoppingList", Alice, confirm: DeleteChosen)).EnsureSuccessStatusCode();

        var left = await _database.PairsAsync("SELECT partition, id FROM recipevault.documents");
        Assert.Equal([(Alice, "samples-marker")], left);
    }
}
