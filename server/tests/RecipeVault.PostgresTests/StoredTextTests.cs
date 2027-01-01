using System.Text.Json;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>What is stored, byte for byte, and that text from a user is never anything but text.</summary>
[Collection(PostgresCollection.Name)]
public sealed class StoredTextTests(PostgresFixture fixture)
{
    private const string Hostile = "'); DROP TABLE recipevault.documents; -- \" \\ @partition $1 {0}";

    private static readonly CancellationToken None = CancellationToken.None;

    private readonly PostgresRecipeRepository _recipes = new(fixture.Database, TimeProvider.System);
    private readonly PostgresRecipePhotoStore _photos = new(fixture.Database);

    [Fact]
    public async Task A_recipe_is_stored_exactly_as_the_serializer_writes_it_also_with_a_null_character()
    {
        var user = TestRecipes.NewUserId("text");
        var recipe = TestRecipes.Make(user, "r-1", "Nul \0, žluté 料理 🍞 <b>") with { Notes = Hostile };

        await _recipes.UpsertAsync(recipe, None);

        Assert.Equal(
            JsonSerializer.Serialize(recipe, RecipeJson.Options),
            await fixture.AdminValueAsync<string>("SELECT body FROM recipevault.documents WHERE partition = $1", user));
        var read = (await _recipes.GetForUpdateAsync(user, "r-1", None))!.Recipe;
        Assert.Equal((recipe.Title, recipe.Notes), (read.Title, read.Notes));
    }

    [Fact]
    public async Task Hostile_text_in_ids_and_versions_is_only_text()
    {
        var user = TestRecipes.NewUserId(Hostile);
        var saved = await _recipes.UpsertAsync(TestRecipes.Make(user, Hostile), None);

        Assert.Equal(saved.Version, (await _recipes.GetForUpdateAsync(user, Hostile, None))!.Version);
        Assert.Equal(DeleteStatus.Conflict, await _recipes.DeleteIfMatchAsync(user, Hostile, Hostile, None));
        Assert.Single(await _recipes.GetManyAsync(user, [Hostile], None));
        Assert.True(await _recipes.DeleteAsync(user, Hostile, None));
        Assert.Equal(0, await _recipes.CountByUserAsync(user, None));
    }

    /// <summary>PostgreSQL's text cannot hold these, and they can come in a request's path.</summary>
    [Theory]
    [InlineData(0)]
    [InlineData(0xd83c)]
    [InlineData(0xdf5e)]
    public async Task An_id_that_cannot_be_stored_is_not_found_and_cannot_be_saved(int character)
    {
        var user = TestRecipes.NewUserId("odd");
        var id = $"a{(char)character}b";
        var recipe = TestRecipes.Make(user, id);

        Assert.Null(await _recipes.GetForUpdateAsync(user, id, None));
        Assert.Empty(await _recipes.GetManyAsync(user, [id], None));
        Assert.Equal(ReplaceStatus.NotFound, (await _recipes.ReplaceAsync(recipe, "\"v\"", None)).Status);
        Assert.Equal(DeleteStatus.NotFound, await _recipes.DeleteIfMatchAsync(user, id, "\"v\"", None));
        Assert.False(await _recipes.DeleteAsync(user, id, None));
        Assert.Null(await _photos.GetAsync(user, id, None));
        await Assert.ThrowsAsync<ArgumentException>(() => _recipes.UpsertAsync(recipe, None));
        Assert.Equal(0, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task A_picture_is_stored_as_its_own_bytes_beside_a_small_document()
    {
        var user = TestRecipes.NewUserId("picture");
        var photo = TestJpeg.Parse(TestJpeg.Canvas);
        var recipe = await _recipes.UpsertAsync(TestRecipes.Make(user, "r-1"), None);
        await _photos.TrySaveAsync(recipe.Recipe with { Photo = photo.Hash }, recipe.Version, photo, None);

        Assert.Equal(
            photo.Bytes.ToArray(),
            await fixture.AdminValueAsync<byte[]>("SELECT data FROM recipevault.documents WHERE partition = $1 AND doc_type = 'photo'", user));
        var body = await fixture.AdminValueAsync<string>("SELECT body FROM recipevault.documents WHERE partition = $1 AND doc_type = 'photo'", user);
        Assert.Equal(
            ["docType", "hash", "id", "recipeId", "userId"],
            JsonDocument.Parse(body).RootElement.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task The_samples_marker_has_the_form_it_has_in_Cosmos()
    {
        var user = TestRecipes.NewUserId("marker");
        var now = new DateTimeOffset(2026, 3, 4, 5, 6, 7, 890, TimeSpan.Zero);

        await new PostgresRecipeRepository(fixture.Database, new FakeTimeProvider(now)).SeedSamplesOnceAsync(user, [], None);

        Assert.Equal(
            $$"""{"id":"samples-marker","userId":"{{user}}","docType":"samples-marker","seededAt":"2026-03-04T05:06:07.890Z"}""",
            await fixture.AdminValueAsync<string>("SELECT body FROM recipevault.documents WHERE partition = $1", user));
    }

    /// <summary>The size the database adds up is the one the app itself measures, for a recipe of today's shape.</summary>
    [Fact]
    public async Task The_total_size_is_what_the_app_measures()
    {
        var user = TestRecipes.NewUserId("size");
        var large = await _recipes.UpsertAsync(TestRecipes.Make(user, "r-1", "žluté") with { Notes = new string('x', 100_000) }, None);
        var small = await _recipes.UpsertAsync(TestRecipes.Make(user, "r-2"), None);
        var both = RecipeStorageLimit.StoredSizeOf(large) + RecipeStorageLimit.StoredSizeOf(small);

        Assert.True(await _recipes.HoldsMoreThanAsync(user, both - 1, new HashSet<string>(), None));
        Assert.False(await _recipes.HoldsMoreThanAsync(user, both, new HashSet<string>(), None));
        Assert.False(await _recipes.HoldsMoreThanAsync(user, RecipeStorageLimit.StoredSizeOf(small), new HashSet<string> { "r-1" }, None));
    }

    /// <summary>A page starts after a recipe and not at a number, so the list may change during a walk.</summary>
    [Fact]
    public async Task A_recipe_added_or_deleted_during_a_walk_makes_no_other_repeat_or_go_missing()
    {
        var user = TestRecipes.NewUserId("walk");
        var pages = new PostgresRecipePages(fixture.Database);
        for (var i = 1; i <= 6; i++)
        {
            await _recipes.UpsertAsync(TestRecipes.Make(user, $"r-{i}", updatedAt: $"2025-01-0{i}T00:00:00.000Z"), None);
        }

        var first = (await pages.ReadPageAsync(user, RecipeQuery.None, 2, null, None))!;
        await _recipes.UpsertAsync(TestRecipes.Make(user, "new", updatedAt: "2025-02-01T00:00:00.000Z"), None);
        await _recipes.DeleteAsync(user, "r-5", None);
        var second = (await pages.ReadPageAsync(user, RecipeQuery.None, 2, first.NextToken, None))!;
        var third = (await pages.ReadPageAsync(user, RecipeQuery.None, 2, second.NextToken, None))!;

        Assert.Equal(["r-6", "r-5", "r-4", "r-3", "r-2", "r-1"], new[] { first, second, third }.SelectMany(p => p.Recipes).Select(r => r.Recipe.Id));
        Assert.Null(third.NextToken);
    }
}
