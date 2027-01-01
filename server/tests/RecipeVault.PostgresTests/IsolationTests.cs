using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// Two users, and every method of every store called for one of them with everything known about the other:
/// ids, versions, page tokens. The other one's rows stay as they are to the last column, and none is returned.
/// Each test lists the methods it calls and compares that with the port, so a new method fails here until it is added.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class IsolationTests(PostgresFixture fixture)
{
    private static readonly CancellationToken None = CancellationToken.None;

    private readonly PostgresRecipeRepository _recipes = new(fixture.Database, TimeProvider.System);
    private readonly PostgresRecipePhotoStore _photos = new(fixture.Database);
    private readonly PostgresUserDocumentStore _documents = new(fixture.Database);
    private readonly PostgresRecipePages _pages = new(fixture.Database);

    private sealed record Victim(string UserId, string RecipeVersion, string PhotoVersion, string PlanVersion, string PageToken, string Rows);

    /// <summary>A user with a recipe and its picture, a second recipe, the samples marker and a meal plan.</summary>
    private async Task<Victim> NewVictimAsync()
    {
        var user = TestRecipes.NewUserId("victim");
        await _recipes.SeedSamplesOnceAsync(user, [TestRecipes.Make(user, "sample", "VICTIM")], None);
        var recipe = await _recipes.UpsertAsync(TestRecipes.Make(user, "r-1", "VICTIM", "2025-06-01T00:00:00.000Z"), None);
        var saved = await _photos.TrySaveAsync(recipe.Recipe with { Photo = TestJpeg.Photo(1).Hash }, recipe.Version, TestJpeg.Photo(1), None);
        var plan = await _documents.TryCreateAsync(user, "meal-plan", MealPlan.Empty, None);
        var page = await _pages.ReadPageAsync(user, RecipeQuery.None, 1, null, None);
        return new Victim(
            user,
            saved.Version!,
            (await _photos.GetAsync(user, "r-1", None))!.Version,
            plan!,
            page!.NextToken!,
            await fixture.EverythingOfAsync(user));
    }

    private static void AssertEveryMethod<TPort>(IEnumerable<string> called) =>
        Assert.Equal(
            typeof(TPort).GetMethods().Where(m => !m.IsSpecialName).Select(m => m.Name).Distinct().Order(StringComparer.Ordinal),
            called.Distinct().Order(StringComparer.Ordinal));

    [Fact]
    public async Task No_method_of_the_recipe_store_reaches_another_users_documents()
    {
        var victim = await NewVictimAsync();
        var me = TestRecipes.NewUserId("me");
        var mine = TestRecipes.Make(me, "r-1", "Mine");
        var calls = new (string Method, Func<Task> Call)[]
        {
            (nameof(IRecipeRepository.ListVersionedByUserAsync), async () => Assert.Empty(await _recipes.ListVersionedByUserAsync(me, None))),
            (nameof(IRecipeRepository.CountByUserAsync), async () => Assert.Equal(0, await _recipes.CountByUserAsync(me, None))),
            (nameof(IRecipeRepository.HoldsMoreThanAsync), async () => Assert.False(await _recipes.HoldsMoreThanAsync(me, 0, new HashSet<string>(), None))),
            (nameof(IRecipeRepository.GetForUpdateAsync), async () => Assert.Null(await _recipes.GetForUpdateAsync(me, "r-1", None))),
            (nameof(IRecipeRepository.GetVersionAsync), async () => Assert.Null(await _recipes.GetVersionAsync(me, "r-1", None))),
            (nameof(IRecipeRepository.GetManyAsync), async () => Assert.Empty(await _recipes.GetManyAsync(me, ["r-1", "sample"], None))),
            (nameof(IRecipeRepository.ReplaceAsync), async () => Assert.Equal(
                ReplaceOutcome.NotFound, await _recipes.ReplaceAsync(mine, victim.RecipeVersion, None))),
            (nameof(IRecipeRepository.DeleteIfMatchAsync), async () => Assert.Equal(
                DeleteStatus.NotFound, await _recipes.DeleteIfMatchAsync(me, "r-1", victim.RecipeVersion, None))),
            (nameof(IRecipeRepository.DeleteAsync), async () => Assert.False(await _recipes.DeleteAsync(me, "r-1", None))),
            (nameof(IRecipeRepository.SeedSamplesOnceAsync), async () => Assert.True(
                await _recipes.SeedSamplesOnceAsync(me, [TestRecipes.Make(me, "sample", "Mine")], None))),
            (nameof(IRecipeRepository.RestoreSamplesAsync), () => _recipes.RestoreSamplesAsync(me, [TestRecipes.Make(me, "sample", "Mine")], None)),
            (nameof(IRecipeRepository.UpsertAsync), () => _recipes.UpsertAsync(mine, None)),
            (nameof(IRecipeRepository.AddRangeAsync), () => _recipes.AddRangeAsync(me, [TestRecipes.Make(me, "r-2")], None)),
            (nameof(IRecipeRepository.AddRangeIfAbsentAsync), () => _recipes.AddRangeIfAbsentAsync(me, [TestRecipes.Make(me, "r-3")], None)),
        };
        AssertEveryMethod<IRecipeRepository>(calls.Select(c => c.Method));
        foreach (var (_, call) in calls)
        {
            await call();
            Assert.Equal(victim.Rows, await fixture.EverythingOfAsync(victim.UserId));
        }

        Assert.DoesNotContain(await _recipes.ListVersionedByUserAsync(me, None), r => r.Recipe.Title == "VICTIM");
    }

    [Fact]
    public async Task No_method_of_the_photo_store_reaches_another_users_documents()
    {
        var victim = await NewVictimAsync();
        var me = TestRecipes.NewUserId("me");
        var mine = TestRecipes.Make(me, "r-1", "Mine");
        var calls = new (string Method, Func<Task> Call)[]
        {
            (nameof(IRecipePhotoStore.GetAsync), async () => Assert.Null(await _photos.GetAsync(me, "r-1", None))),
            (nameof(IRecipePhotoStore.ListAsync), async () => Assert.Empty(await _photos.ListAsync(me, None))),
            (nameof(IRecipePhotoStore.CountAsync), async () => Assert.Equal(0, await _photos.CountAsync(me, None))),
            (nameof(IRecipePhotoStore.TrySaveAsync), async () => Assert.Equal(
                ReplaceOutcome.NotFound, await _photos.TrySaveAsync(mine, victim.RecipeVersion, TestJpeg.Photo(2), None))),
            (nameof(IRecipePhotoStore.TryRemoveAsync), async () => Assert.Equal(
                ReplaceOutcome.NotFound, await _photos.TryRemoveAsync(mine, victim.RecipeVersion, None))),
            (nameof(IRecipePhotoStore.DeleteAsync), () => _photos.DeleteAsync(me, "r-1", victim.PhotoVersion, None)),
        };
        AssertEveryMethod<IRecipePhotoStore>(calls.Select(c => c.Method));
        foreach (var (_, call) in calls)
        {
            await call();
            Assert.Equal(victim.Rows, await fixture.EverythingOfAsync(victim.UserId));
        }

        Assert.Equal(0, await fixture.RowsOfAsync(me));
    }

    [Fact]
    public async Task No_method_of_the_document_store_reaches_another_users_documents()
    {
        var victim = await NewVictimAsync();
        var me = TestRecipes.NewUserId("me");
        var calls = new (string Method, Func<Task> Call)[]
        {
            (nameof(IUserDocumentStore.GetAsync), async () => Assert.Null(await _documents.GetAsync<MealPlan>(me, "meal-plan", None))),
            (nameof(IUserDocumentStore.TryReplaceAsync), async () => Assert.Null(
                await _documents.TryReplaceAsync(me, "meal-plan", MealPlan.Empty, victim.PlanVersion, None))),
            (nameof(IUserDocumentStore.DeleteAsync), () => _documents.DeleteAsync(me, "meal-plan", None)),
            (nameof(IUserDocumentStore.TryCreateAsync), async () => Assert.NotNull(
                await _documents.TryCreateAsync(me, "meal-plan", MealPlan.Empty, None))),
        };
        AssertEveryMethod<IUserDocumentStore>(calls.Select(c => c.Method));
        foreach (var (_, call) in calls)
        {
            await call();
            Assert.Equal(victim.Rows, await fixture.EverythingOfAsync(victim.UserId));
        }
    }

    [Fact]
    public async Task Another_users_page_token_and_delete_all_my_data_stay_with_the_user_who_asks()
    {
        var victim = await NewVictimAsync();
        var me = TestRecipes.NewUserId("me");
        await _recipes.UpsertAsync(TestRecipes.Make(me, "a", "Mine", "2024-01-01T00:00:00.000Z"), None);

        var page = await _pages.ReadPageAsync(me, RecipeQuery.None, 10, victim.PageToken, None);

        Assert.Equal(["a"], page!.Recipes.Select(r => r.Recipe.Id));
        Assert.Equal(1, await new PostgresRecipeEraser(fixture.Database).DeleteAllRecipesAsync(me, None));
        Assert.Equal(victim.Rows, await fixture.EverythingOfAsync(victim.UserId));
    }

    /// <summary>A picture's id comes from the recipe's, so two users with the same recipe id have the same picture id too.</summary>
    [Fact]
    public async Task Delete_all_my_data_leaves_another_users_recipe_and_picture_of_the_same_ids()
    {
        var victim = await NewVictimAsync();
        var me = TestRecipes.NewUserId("me");
        var mine = await _recipes.UpsertAsync(TestRecipes.Make(me, "r-1", "Mine"), None);
        await _photos.TrySaveAsync(mine.Recipe with { Photo = TestJpeg.Photo(2).Hash }, mine.Version, TestJpeg.Photo(2), None);
        Assert.Equal(1, await _photos.CountAsync(me, None));

        Assert.Equal(1, await new PostgresRecipeEraser(fixture.Database).DeleteAllRecipesAsync(me, None));

        Assert.Equal(0, await fixture.RowsOfAsync(me));
        Assert.Equal(victim.Rows, await fixture.EverythingOfAsync(victim.UserId));
    }

    [Theory]
    [InlineData("")]
    [InlineData(null)]
    [InlineData("a\0b")]
    public async Task A_call_without_a_usable_partition_is_refused(string? partition)
    {
        await Assert.ThrowsAsync<ArgumentException>(() => fixture.Database.ReadAsync(partition!, (d, t) => d.CountAsync("recipe", t), None));
        await Assert.ThrowsAsync<ArgumentException>(() => fixture.Database.ReadLongAsync(partition!, (d, t) => d.CountAsync("recipe", t), None));
        await Assert.ThrowsAsync<ArgumentException>(() => fixture.Database.WriteAsync(partition!, (d, t) => d.DeleteAsync("x", t), None));
    }
}
