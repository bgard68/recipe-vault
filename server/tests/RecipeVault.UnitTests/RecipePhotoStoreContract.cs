using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;
using Xunit;

namespace RecipeVault.Tests;

/// <summary>
/// What every <see cref="IRecipePhotoStore"/> must do, run as the same assertions against the
/// in-memory fake, the local-file store and Cosmos DB through the emulator (linked into the Cosmos
/// test project). Every test uses a fresh user id, so a shared store is fine.
/// </summary>
public abstract class RecipePhotoStoreContract
{
    protected static readonly CancellationToken None = CancellationToken.None;

    protected abstract IRecipePhotoStore Photos { get; }

    protected abstract IRecipeRepository Recipes { get; }

    /// <summary>A recipe of a new user, stored, with its version.</summary>
    protected async Task<VersionedRecipe> NewRecipeAsync(string label, string id = "r-1")
    {
        var recipe = new Recipe(
            Id: id,
            UserId: $"{label}-{Guid.NewGuid():N}",
            Title: "Toast",
            Description: "Bread, heated.",
            Category: "Breakfast",
            Difficulty: "Easy",
            PrepTime: 1,
            CookTime: 3,
            Servings: 1,
            Rating: 4,
            Favorite: false,
            Tags: ["quick"],
            Ingredients: [new Ingredient("i-1", "2", "slices", "bread")],
            Steps: ["Toast it."],
            Notes: string.Empty,
            ImageUrl: null,
            SourceUrl: null,
            CreatedAt: "2025-01-01T00:00:00.000Z",
            UpdatedAt: "2025-01-01T00:00:00.000Z");
        return await Recipes.UpsertAsync(recipe, None);
    }

    protected Task<VersionedRecipe?> ReadAsync(Recipe recipe) => Recipes.GetForUpdateAsync(recipe.UserId, recipe.Id, None);

    protected Task<StoredRecipePhoto?> PhotoAsync(Recipe recipe) => Photos.GetAsync(recipe.UserId, recipe.Id, None);

    /// <summary>Saves the picture with the recipe, which must be stored at the given version.</summary>
    protected async Task<VersionedRecipe> SaveAsync(VersionedRecipe at, JpegPhoto photo)
    {
        var outcome = await Photos.TrySaveAsync(at.Recipe with { Photo = photo.Hash }, at.Version, photo, None);
        Assert.Equal(ReplaceStatus.Replaced, outcome.Status);
        return new VersionedRecipe(outcome.Recipe!, outcome.Version!);
    }

    [Fact]
    public async Task A_picture_is_saved_with_its_recipe_and_read_back_whole()
    {
        var before = await NewRecipeAsync("photo-save");
        var photo = TestJpeg.Parse(TestJpeg.Canvas);
        Assert.Null(await PhotoAsync(before.Recipe));

        var saved = await SaveAsync(before, photo);

        var stored = (await ReadAsync(before.Recipe))!;
        Assert.Equal(photo.Hash, stored.Recipe.Photo);
        Assert.Equal(saved.Version, stored.Version);
        Assert.NotEqual(before.Version, stored.Version);
        var read = (await PhotoAsync(before.Recipe))!;
        Assert.Equal(photo.Hash, read.Hash);
        Assert.Equal(photo.Bytes.ToArray(), read.Jpeg.ToArray());
    }

    [Fact]
    public async Task A_new_picture_takes_the_place_of_the_old_one()
    {
        var first = await SaveAsync(await NewRecipeAsync("photo-replace"), TestJpeg.Photo(1));
        var old = (await PhotoAsync(first.Recipe))!;

        await SaveAsync(first, TestJpeg.Photo(2));

        var current = (await PhotoAsync(first.Recipe))!;
        Assert.Equal(TestJpeg.Photo(2).Hash, current.Hash);
        Assert.NotEqual(old.Version, current.Version);
        Assert.Equal(1, await Photos.CountAsync(first.Recipe.UserId, None));
    }

    [Fact]
    public async Task A_recipe_that_changed_meanwhile_keeps_its_own_picture()
    {
        var before = await NewRecipeAsync("photo-conflict");
        var changed = await SaveAsync(before, TestJpeg.Photo(1));

        var save = await Photos.TrySaveAsync(before.Recipe with { Photo = TestJpeg.Photo(2).Hash }, before.Version, TestJpeg.Photo(2), None);
        var remove = await Photos.TryRemoveAsync(before.Recipe, before.Version, None);

        Assert.Equal((ReplaceStatus.Conflict, ReplaceStatus.Conflict), (save.Status, remove.Status));
        Assert.Equal(TestJpeg.Photo(1).Hash, (await PhotoAsync(before.Recipe))!.Hash);
        Assert.Equal(changed.Version, (await ReadAsync(before.Recipe))!.Version);
    }

    [Fact]
    public async Task A_deleted_recipe_gets_no_picture_and_is_not_made_again()
    {
        var gone = await NewRecipeAsync("photo-gone");
        await Recipes.DeleteAsync(gone.Recipe.UserId, gone.Recipe.Id, None);

        var save = await Photos.TrySaveAsync(gone.Recipe, gone.Version, TestJpeg.Photo(), None);
        var remove = await Photos.TryRemoveAsync(gone.Recipe, gone.Version, None);

        Assert.Equal((ReplaceStatus.NotFound, ReplaceStatus.NotFound), (save.Status, remove.Status));
        Assert.Null(await ReadAsync(gone.Recipe));
        Assert.Null(await PhotoAsync(gone.Recipe));
    }

    [Fact]
    public async Task Removing_a_picture_changes_the_recipe_with_it_also_when_the_picture_is_already_gone()
    {
        var saved = await SaveAsync(await NewRecipeAsync("photo-remove"), TestJpeg.Photo());

        var first = await Photos.TryRemoveAsync(saved.Recipe with { Photo = null }, saved.Version, None);
        Assert.Equal(ReplaceStatus.Replaced, first.Status);
        Assert.Null((await ReadAsync(saved.Recipe))!.Recipe.Photo);
        Assert.Null(await PhotoAsync(saved.Recipe));

        var second = await Photos.TryRemoveAsync(first.Recipe! with { Title = "Bread" }, first.Version!, None);
        Assert.Equal(ReplaceStatus.Replaced, second.Status);
        var stored = (await ReadAsync(saved.Recipe))!;
        Assert.Equal(("Bread", second.Version), (stored.Recipe.Title, stored.Version));
    }

    [Fact]
    public async Task Pictures_are_listed_and_counted_for_their_own_user()
    {
        var mine = await SaveAsync(await NewRecipeAsync("photo-list"), TestJpeg.Photo(1));
        var second = await Recipes.UpsertAsync(mine.Recipe with { Id = "r-2", Photo = null }, None);
        await SaveAsync(second, TestJpeg.Photo(2));
        await Recipes.UpsertAsync(mine.Recipe with { Id = "r-3", Photo = null }, None);
        var other = await SaveAsync(await NewRecipeAsync("photo-list-other"), TestJpeg.Photo(3));

        var entries = await Photos.ListAsync(mine.Recipe.UserId, None);

        Assert.Equal(
            [("r-1", TestJpeg.Photo(1).Hash), ("r-2", TestJpeg.Photo(2).Hash)],
            entries.Select(e => (e.RecipeId, e.Hash)).Order());
        Assert.Equal(
            (await PhotoAsync(mine.Recipe))!.Version,
            entries.Single(e => e.RecipeId == "r-1").Version);
        Assert.Equal(2, await Photos.CountAsync(mine.Recipe.UserId, None));
        Assert.Equal(1, await Photos.CountAsync(other.Recipe.UserId, None));
        Assert.Equal(0, await Photos.CountAsync("photo-nobody", None));
        Assert.Empty(await Photos.ListAsync("photo-nobody", None));
    }

    [Fact]
    public async Task A_picture_alone_is_deleted_only_at_the_version_that_was_read()
    {
        var first = await SaveAsync(await NewRecipeAsync("photo-delete"), TestJpeg.Photo(1));
        var (userId, id) = (first.Recipe.UserId, first.Recipe.Id);
        var old = (await PhotoAsync(first.Recipe))!.Version;
        await SaveAsync(first, TestJpeg.Photo(2));

        await Photos.DeleteAsync(userId, id, old, None);
        Assert.Equal(TestJpeg.Photo(2).Hash, (await PhotoAsync(first.Recipe))!.Hash);

        var current = (await PhotoAsync(first.Recipe))!.Version;
        await Photos.DeleteAsync(userId, id, current, None);
        await Photos.DeleteAsync(userId, id, current, None);
        Assert.Null(await PhotoAsync(first.Recipe));
        Assert.NotNull(await ReadAsync(first.Recipe));
    }

    [Fact]
    public async Task A_recipe_id_of_any_characters_can_have_a_picture()
    {
        var saved = await SaveAsync(await NewRecipeAsync("photo-id", "seed-crème brûlée"), TestJpeg.Photo());

        Assert.NotNull(await PhotoAsync(saved.Recipe));
        Assert.Equal(saved.Recipe.Id, Assert.Single(await Photos.ListAsync(saved.Recipe.UserId, None)).RecipeId);
    }

    [Fact]
    public async Task A_cancelled_call_changes_nothing()
    {
        var before = await NewRecipeAsync("photo-cancel");
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => Photos.TrySaveAsync(before.Recipe with { Photo = TestJpeg.Photo().Hash }, before.Version, TestJpeg.Photo(), cancelled.Token));

        Assert.Equal(before.Version, (await ReadAsync(before.Recipe))!.Version);
        Assert.Null(await PhotoAsync(before.Recipe));
    }
}
