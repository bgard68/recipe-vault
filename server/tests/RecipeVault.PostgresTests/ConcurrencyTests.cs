using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// Two connections at the critical point. Most tests let a second one change something and hold its commit
/// back until the store's call is seen waiting for it, so the order is the same at every run.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class ConcurrencyTests(PostgresFixture fixture)
{
    private static readonly CancellationToken None = CancellationToken.None;

    private readonly PostgresRecipeRepository _recipes = new(fixture.Database, TimeProvider.System);
    private readonly PostgresRecipePhotoStore _photos = new(fixture.Database);
    private readonly PostgresUserDocumentStore _documents = new(fixture.Database);

    /// <summary>Starts the call, waits until it stands at what the holder has, commits the holder, and returns the answer.</summary>
    private async Task<T> BehindAsync<T>(Holder holder, Func<Task<T>> call)
    {
        var answer = Task.Run(call);
        await fixture.UntilBlockedAsync();
        Assert.False(answer.IsCompleted);
        await holder.CommitAsync();
        return await answer;
    }

    private async Task<(string User, VersionedRecipe Saved)> NewRecipeAsync(string id = "r-1")
    {
        var user = TestRecipes.NewUserId("race");
        return (user, await _recipes.UpsertAsync(TestRecipes.Make(user, id), None));
    }

    private async Task<string> ChangeAsync(string call, VersionedRecipe saved) => call switch
    {
        "replace" => (await _recipes.ReplaceAsync(saved.Recipe with { Title = "Lost" }, saved.Version, None)).Status.ToString(),
        "delete" => (await _recipes.DeleteIfMatchAsync(saved.Recipe.UserId, "r-1", saved.Version, None)).ToString(),
        "photo" => (await _photos.TrySaveAsync(saved.Recipe, saved.Version, TestJpeg.Photo(), None)).Status.ToString(),
        _ => throw new ArgumentOutOfRangeException(nameof(call)),
    };

    [Theory]
    [InlineData("replace")]
    [InlineData("delete")]
    [InlineData("photo")]
    public async Task A_change_behind_another_ones_change_is_a_conflict(string call)
    {
        var (user, saved) = await NewRecipeAsync();
        await using var holder = await Holder.StartAsync(fixture);
        await holder.ChangeAsync(user, "r-1");

        Assert.Equal("Conflict", await BehindAsync(holder, () => ChangeAsync(call, saved)));

        var stored = (await _recipes.GetForUpdateAsync(user, "r-1", None))!;
        Assert.Equal(("Toast", "\"theirs\""), (stored.Recipe.Title, stored.Version));
        Assert.Equal(1, await fixture.RowsOfAsync(user));
    }

    [Theory]
    [InlineData("replace")]
    [InlineData("delete")]
    [InlineData("photo")]
    public async Task A_change_behind_a_delete_finds_nothing_and_brings_nothing_back(string call)
    {
        var (user, saved) = await NewRecipeAsync();
        await using var holder = await Holder.StartAsync(fixture);
        await holder.DeleteAsync(user, "r-1");

        Assert.Equal("NotFound", await BehindAsync(holder, () => ChangeAsync(call, saved)));

        Assert.Equal(0, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task An_unconditional_delete_behind_a_change_deletes_what_is_stored_by_then()
    {
        var (user, _) = await NewRecipeAsync();
        await using var holder = await Holder.StartAsync(fixture);
        await holder.ChangeAsync(user, "r-1");

        Assert.True(await BehindAsync(holder, () => _recipes.DeleteAsync(user, "r-1", None)));

        Assert.Equal(0, await fixture.RowsOfAsync(user));
    }

    /// <summary>Whichever gets the recipe first, the other waits for it: the delete then takes the picture, or the save finds no recipe.</summary>
    [Fact]
    public async Task A_delete_and_a_picture_saved_at_once_leave_no_picture_behind()
    {
        for (var round = 0; round < 20; round++)
        {
            var (user, saved) = await NewRecipeAsync();
            var photo = TestJpeg.Photo(1);

            await Task.WhenAll(
                Task.Run(() => _photos.TrySaveAsync(saved.Recipe with { Photo = photo.Hash }, saved.Version, photo, None)),
                Task.Run(() => _recipes.DeleteAsync(user, "r-1", None)));

            Assert.Equal(0, await fixture.RowsOfAsync(user));
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_keyed_save_waits_for_one_with_the_same_id_and_writes_nothing_only_if_that_is_stored(bool commits)
    {
        var user = TestRecipes.NewUserId("keyed");
        await using var holder = await Holder.StartAsync(fixture);
        await holder.InsertAsync(user, "b", "recipe");
        IReadOnlyList<Recipe> range = [TestRecipes.Make(user, "a"), TestRecipes.Make(user, "b"), TestRecipes.Make(user, "c")];

        var call = Task.Run(() => _recipes.AddRangeIfAbsentAsync(user, range, None));
        await fixture.UntilBlockedAsync();
        await (commits ? holder.CommitAsync() : holder.DisposeAsync().AsTask());

        Assert.Equal(commits, await call is null);
        Assert.Equal(commits ? 1 : 3, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task A_first_save_behind_another_first_save_loses()
    {
        var user = TestRecipes.NewUserId("first");
        await using var holder = await Holder.StartAsync(fixture);
        await holder.InsertAsync(user, "userdoc-meal-plan", "user-document", """{"content":{}}""");

        Assert.Null(await BehindAsync(holder, () => _documents.TryCreateAsync(user, "meal-plan", MealPlan.Empty, None)));

        Assert.Equal("\"theirs\"", (await _documents.GetAsync<MealPlan>(user, "meal-plan", None))!.Version);
    }

    [Fact]
    public async Task A_document_save_behind_another_one_is_refused()
    {
        var user = TestRecipes.NewUserId("plan");
        var version = (await _documents.TryCreateAsync(user, "meal-plan", MealPlan.Empty, None))!;
        await using var holder = await Holder.StartAsync(fixture);
        await holder.ChangeAsync(user, "userdoc-meal-plan");

        Assert.Null(await BehindAsync(holder, () => _documents.TryReplaceAsync(user, "meal-plan", MealPlan.Empty, version, None)));
    }

    /// <summary>Both found no marker. The second waits at the first one's, and then adds nothing.</summary>
    [Fact]
    public async Task Seeding_behind_another_seeding_adds_nothing()
    {
        var user = TestRecipes.NewUserId("seed");
        await using var holder = await Holder.StartAsync(fixture);
        await holder.InsertAsync(user, "samples-marker", "samples-marker");

        Assert.False(await BehindAsync(holder, () => _recipes.SeedSamplesOnceAsync(user, [TestRecipes.Make(user, "s-1")], None)));

        Assert.Equal(1, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task Of_many_seedings_at_once_one_adds_the_samples()
    {
        var user = TestRecipes.NewUserId("seeds");
        IReadOnlyList<Recipe> samples = [.. Enumerable.Range(1, 9).Select(i => TestRecipes.Make(user, $"s-{i}"))];

        var results = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(() => _recipes.SeedSamplesOnceAsync(user, samples, None))));

        Assert.Single(results, seeded => seeded);
        Assert.Equal(samples.Count, await _recipes.CountByUserAsync(user, None));
    }

    [Fact]
    public async Task The_samples_are_only_loaded_when_the_marker_is_missing_and_a_failure_writes_nothing()
    {
        var user = TestRecipes.NewUserId("load");
        await Assert.ThrowsAsync<FormatException>(() => _recipes.SeedSamplesOnceAsync(user, _ => throw new FormatException(), None));
        Assert.Equal(0, await fixture.RowsOfAsync(user));

        Assert.True(await _recipes.SeedSamplesOnceAsync(user, [], None));
        Assert.False(await _recipes.SeedSamplesOnceAsync(user, _ => throw new FormatException("asked again"), None));
    }

    [Fact]
    public async Task Delete_all_behind_an_edit_deletes_the_edited_recipe_too()
    {
        var (user, _) = await NewRecipeAsync();
        await using var holder = await Holder.StartAsync(fixture);
        await holder.ChangeAsync(user, "r-1");

        Assert.Equal(1, await BehindAsync(holder, () => new PostgresRecipeEraser(fixture.Database).DeleteAllRecipesAsync(user, None)));

        Assert.Equal(0, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task Delete_all_takes_the_pictures_of_its_recipes_and_leaves_the_rest()
    {
        var (user, saved) = await NewRecipeAsync();
        await _photos.TrySaveAsync(saved.Recipe with { Photo = TestJpeg.Photo().Hash }, saved.Version, TestJpeg.Photo(), None);
        await _documents.TryCreateAsync(user, "meal-plan", MealPlan.Empty, None);
        await _recipes.SeedSamplesOnceAsync(user, [], None);

        Assert.Equal(1, await new PostgresRecipeEraser(fixture.Database).DeleteAllRecipesAsync(user, None));

        Assert.Equal(0, await _photos.CountAsync(user, None));
        Assert.Equal(2, await fixture.RowsOfAsync(user));
    }

    /// <summary>
    /// The store has recipe a and waits for b, which the holder has; then the holder asks for a. The holder
    /// is told to look for a deadlock only after a minute, so PostgreSQL ends the store's transaction.
    /// </summary>
    [Fact]
    public async Task A_deadlock_is_tried_again_and_the_call_succeeds()
    {
        var user = TestRecipes.NewUserId("deadlock");
        var runs = 0;
        await _recipes.AddRangeAsync(user, [TestRecipes.Make(user, "a"), TestRecipes.Make(user, "b")], None);
        await using var holder = await Holder.StartAsync(fixture);
        await holder.RunAsync("SET LOCAL deadlock_timeout = '60s'");
        await holder.ChangeAsync(user, "b");

        var call = Task.Run(() => fixture.Database.WriteAsync(
            user,
            async (documents, token) =>
            {
                runs++;
                return (await documents.LockVersionAsync("a", token), await documents.LockVersionAsync("b", token));
            },
            None));
        await fixture.UntilBlockedAsync();
        Assert.Equal(1, await holder.ChangeAsync(user, "a"));
        await holder.CommitAsync();

        Assert.Equal(("\"theirs\"", "\"theirs\""), await call);
        Assert.Equal(2, runs);
    }

    [Fact]
    public async Task Ranges_with_the_same_ids_in_another_order_do_not_block_each_other()
    {
        var user = TestRecipes.NewUserId("order");
        IReadOnlyList<Recipe> up = [.. Enumerable.Range(0, 50).Select(i => TestRecipes.Make(user, $"r-{i:00}"))];
        IReadOnlyList<Recipe> down = [.. Enumerable.Reverse(up)];

        var results = await Task.WhenAll(Enumerable.Range(0, 8).Select(i => Task.Run(
            () => _recipes.AddRangeIfAbsentAsync(user, i % 2 == 0 ? up : down, None))));

        Assert.Single(results, saved => saved is not null);
        Assert.Equal(50, await _recipes.CountByUserAsync(user, None));
    }
}
