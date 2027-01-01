using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;
using Xunit;

namespace RecipeVault.Tests;

/// <summary>
/// What every <see cref="IDeletedRecipeStore"/> must do, run as the same assertions against the in-memory
/// fake, the local-file store and Cosmos DB through the emulator (linked into the Cosmos test project). All
/// three stores are over the same data. Every test uses fresh user ids, so a shared store is fine.
/// </summary>
public abstract class DeletedRecipeStoreContract
{
    private const string Id = "r-1";

    protected static readonly CancellationToken None = CancellationToken.None;

    private static readonly DateTimeOffset Now = new(2026, 12, 31, 10, 0, 0, 123, TimeSpan.Zero);

    protected abstract IDeletedRecipeStore Deleted { get; }

    protected abstract IRecipeRepository Recipes { get; }

    protected abstract IRecipePhotoStore Photos { get; }

    private static string NewUser(string label) => $"{label}-{Guid.NewGuid():N}";

    private static Recipe NewRecipe(string userId, string id = Id, string title = "Crème brûlée") => new(
        Id: id,
        UserId: userId,
        Title: title,
        Description: "Cream, set and burnt.",
        Category: "Dessert",
        Difficulty: "Medium",
        PrepTime: 15,
        CookTime: 40,
        Servings: 4,
        Rating: 5,
        Favorite: true,
        Tags: ["french", "eggs"],
        Ingredients: [new Ingredient("i-1", "500", "ml", "cream"), new Ingredient("i-2", "5", "", "egg yolks")],
        Steps: ["Mix.", "Bake."],
        Notes: "Less sugar <next> time & a hotter flame.",
        ImageUrl: null,
        SourceUrl: "https://example.com/brulee",
        CreatedAt: "2025-01-01T00:00:00.000Z",
        UpdatedAt: "2025-02-01T00:00:00.000Z");

    private Task<VersionedRecipe> SaveAsync(Recipe recipe) => Recipes.UpsertAsync(recipe, None);

    private async Task<VersionedRecipe> SaveWithPhotoAsync(Recipe recipe, JpegPhoto photo)
    {
        var saved = await SaveAsync(recipe);
        var outcome = await Photos.TrySaveAsync(saved.Recipe with { Photo = photo.Hash }, saved.Version, photo, None);
        Assert.Equal(ReplaceStatus.Replaced, outcome.Status);
        return new VersionedRecipe(outcome.Recipe!, outcome.Version!);
    }

    /// <summary>Moves it, and cleans up the picture as the caller does for a store that leaves it.</summary>
    private async Task<string> MoveAsync(string userId, string id = Id, DateTimeOffset? now = null)
    {
        var outcome = await Deleted.MoveAsync(userId, id, version: null, now ?? Now, None);
        Assert.Equal(MoveStatus.Moved, outcome.Status);
        await new RecipePhotoService(Recipes, Photos, TimeProvider.System).RemoveStaleAsync(userId, id, None);
        return outcome.DeletedId!;
    }

    private async Task<DeletedRecipeFound> FindAsync(string userId, string deletedId)
    {
        var found = await Deleted.FindAsync(userId, deletedId, None);
        Assert.NotNull(found);
        return found;
    }

    private async Task<RestoreOutcome> RestoreAsync(string userId, string deletedId, string asId = Id) =>
        await Deleted.TryRestoreAsync(userId, deletedId, await FindAsync(userId, deletedId), asId, None);

    private Task<VersionedRecipe?> ReadAsync(string userId, string id = Id) => Recipes.GetForUpdateAsync(userId, id, None);

    private static void AssertSame(Recipe expected, Recipe? actual)
    {
        Assert.NotNull(actual);
        Assert.Equivalent(expected, actual, strict: true);
    }

    [Fact]
    public async Task A_moved_recipe_is_gone_and_listed_with_its_header()
    {
        var user = NewUser("deleted-move");
        await SaveAsync(NewRecipe(user));

        var id = await MoveAsync(user);

        Assert.Matches(@"\Adeleted-[0-9a-f]{64}\z", id);
        Assert.Null(await ReadAsync(user));
        Assert.Equal(0, await Recipes.CountByUserAsync(user, None));
        Assert.Empty(await Recipes.ListVersionedByUserAsync(user, None));
        var header = Assert.Single(await Deleted.ListAsync(user, None));
        Assert.Equal((id, Id, "Crème brûlée", "2026-12-31T10:00:00.123Z"), (header.Id, header.RecipeId, header.Title, header.DeletedAt));
        Assert.InRange(header.Bytes, 300, 5_000);
    }

    [Fact]
    public async Task A_moved_recipe_is_found_whole()
    {
        var user = NewUser("deleted-find");
        var saved = await SaveWithPhotoAsync(NewRecipe(user), TestJpeg.Photo(1));

        var found = await FindAsync(user, await MoveAsync(user));

        Assert.Null(found.RestoredAs);
        AssertSame(saved.Recipe, found.Content?.Recipe);
        Assert.True(found.Content!.HasPhoto);
        Assert.Equal(Assert.Single(await Deleted.ListAsync(user, None)), found.Entry);
    }

    [Fact]
    public async Task A_picture_counts_in_the_bytes_and_not_as_one_of_the_users_pictures()
    {
        var user = NewUser("deleted-bytes");
        var photo = TestJpeg.Parse(TestJpeg.Make(scanBytes: 50_000));
        await SaveWithPhotoAsync(NewRecipe(user), photo);

        await MoveAsync(user);

        Assert.True(Assert.Single(await Deleted.ListAsync(user, None)).Bytes >= photo.Bytes.Length);
        Assert.Equal(0, await Photos.CountAsync(user, None));
        Assert.Null(await Photos.GetAsync(user, Id, None));
    }

    [Fact]
    public async Task A_recipe_that_is_not_there_is_not_moved()
    {
        var user = NewUser("deleted-none");

        var outcomes = new[]
        {
            await Deleted.MoveAsync(user, Id, version: null, Now, None),
            await Deleted.MoveAsync(user, Id, "\"v\"", Now, None),
        };

        Assert.All(outcomes, outcome => Assert.Equal(new MoveOutcome(MoveStatus.NotFound), outcome));
        Assert.Empty(await Deleted.ListAsync(user, None));
    }

    [Fact]
    public async Task A_conditional_move_takes_only_the_version_it_names()
    {
        var user = NewUser("deleted-version");
        var first = await SaveAsync(NewRecipe(user));
        var second = await SaveAsync(first.Recipe with { Title = "Flan" });

        var refused = await Deleted.MoveAsync(user, Id, first.Version, Now, None);

        Assert.Equal(new MoveOutcome(MoveStatus.Conflict), refused);
        Assert.Equal(second.Version, (await ReadAsync(user))!.Version);
        Assert.Empty(await Deleted.ListAsync(user, None));

        var moved = await Deleted.MoveAsync(user, Id, second.Version, Now, None);

        Assert.Equal(MoveStatus.Moved, moved.Status);
        Assert.Null(await ReadAsync(user));
        var kept = Assert.Single(await Deleted.ListAsync(user, None));
        Assert.Equal((moved.DeletedId, "Flan"), (kept.Id, kept.Title));
    }

    [Fact]
    public async Task The_same_recipe_deleted_twice_is_kept_twice_and_the_newest_comes_first()
    {
        var user = NewUser("deleted-twice");
        await SaveAsync(NewRecipe(user));
        var first = await MoveAsync(user);
        await SaveAsync(NewRecipe(user));
        var second = await MoveAsync(user, now: Now.AddMinutes(1));
        await SaveAsync(NewRecipe(user, "r-2"));
        var older = await MoveAsync(user, "r-2", Now.AddMinutes(-1));

        Assert.NotEqual(first, second);
        Assert.Equal([second, first, older], (await Deleted.ListAsync(user, None)).Select(d => d.Id));
    }

    [Fact]
    public async Task A_recipe_deleted_long_ago_is_still_listed_and_left_to_the_caller()
    {
        var user = NewUser("deleted-old");
        await SaveAsync(NewRecipe(user));

        var id = await MoveAsync(user, now: new DateTimeOffset(2020, 1, 1, 0, 0, 0, TimeSpan.Zero));

        Assert.Equal(id, Assert.Single(await Deleted.ListAsync(user, None)).Id);
        Assert.NotNull((await FindAsync(user, id)).Entry);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_restore_brings_everything_back_under_either_id(bool underANewId)
    {
        var user = NewUser("deleted-restore");
        var photo = TestJpeg.Parse(TestJpeg.Canvas);
        var before = (await SaveWithPhotoAsync(NewRecipe(user), photo)).Recipe;
        var id = await MoveAsync(user);
        var asId = underANewId ? Guid.NewGuid().ToString() : Id;

        var outcome = await RestoreAsync(user, id, asId);

        Assert.Equal(RestoreStatus.Restored, outcome.Status);
        var stored = (await ReadAsync(user, asId))!;
        AssertSame(before with { Id = asId }, stored.Recipe);
        AssertSame(stored.Recipe, outcome.Recipe?.Recipe);
        Assert.Equal(stored.Version, outcome.Recipe!.Version);
        var picture = (await Photos.GetAsync(user, asId, None))!;
        Assert.Equal(photo.Hash, picture.Hash);
        Assert.Equal(photo.Bytes.ToArray(), picture.Jpeg.ToArray());
        Assert.Equal(1, await Photos.CountAsync(user, None));
        Assert.Equal(1, await Recipes.CountByUserAsync(user, None));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_restore_leaves_a_marker_that_says_where_the_recipe_is(bool underANewId)
    {
        var user = NewUser("deleted-marker");
        await SaveAsync(NewRecipe(user));
        var id = await MoveAsync(user);
        var before = await FindAsync(user, id);
        var asId = underANewId ? "r-new" : Id;
        Assert.Equal(RestoreStatus.Restored, (await RestoreAsync(user, id, asId)).Status);

        var found = await FindAsync(user, id);

        Assert.Equal(new RestoredRecipe(asId, underANewId), found.RestoredAs);
        Assert.Null(found.Content);
        Assert.Empty(await Deleted.ListAsync(user, None));
        Assert.Equal(RestoreStatus.Changed, (await Deleted.TryRestoreAsync(user, id, before, "r-third", None)).Status);
        Assert.Null(await ReadAsync(user, "r-third"));
        Assert.Equal(1, await Recipes.CountByUserAsync(user, None));
    }

    [Fact]
    public async Task A_restore_never_overwrites_a_recipe_and_can_then_take_another_id()
    {
        var user = NewUser("deleted-taken");
        await SaveWithPhotoAsync(NewRecipe(user), TestJpeg.Photo(1));
        var id = await MoveAsync(user);
        var other = await SaveWithPhotoAsync(NewRecipe(user, title: "Another"), TestJpeg.Photo(2));

        Assert.Equal(new RestoreOutcome(RestoreStatus.IdTaken), await RestoreAsync(user, id));

        Assert.Equal(other.Version, (await ReadAsync(user))!.Version);
        Assert.Equal(TestJpeg.Photo(2).Hash, (await Photos.GetAsync(user, Id, None))!.Hash);
        Assert.Equal(id, Assert.Single(await Deleted.ListAsync(user, None)).Id);

        Assert.Equal(RestoreStatus.Restored, (await RestoreAsync(user, id, "r-2")).Status);

        Assert.Equal(other.Version, (await ReadAsync(user))!.Version);
        Assert.Equal(TestJpeg.Photo(1).Hash, (await Photos.GetAsync(user, "r-2", None))!.Hash);
    }

    [Fact]
    public async Task Two_restores_at_the_same_time_make_one_recipe()
    {
        var user = NewUser("deleted-race");
        await SaveAsync(NewRecipe(user));
        var id = await MoveAsync(user);
        var found = await FindAsync(user, id);

        var outcomes = await Task.WhenAll(
            new[] { Id, "r-2", "r-3" }.Select(asId => Task.Run(() => Deleted.TryRestoreAsync(user, id, found, asId, None))));

        Assert.Equal(
            [RestoreStatus.Restored, RestoreStatus.Changed, RestoreStatus.Changed], outcomes.Select(o => o.Status).Order());
        Assert.Equal(1, await Recipes.CountByUserAsync(user, None));
    }

    [Fact]
    public async Task Two_deletes_at_the_same_time_keep_one_copy()
    {
        var user = NewUser("deleted-move-race");
        await SaveAsync(NewRecipe(user));

        var outcomes = await Task.WhenAll(
            Enumerable.Range(0, 2).Select(_ => Task.Run(() => Deleted.MoveAsync(user, Id, version: null, Now, None))));

        Assert.Single(outcomes, o => o.Status == MoveStatus.Moved);
        Assert.Single(outcomes, o => o.Status == MoveStatus.NotFound);
        Assert.Single(await Deleted.ListAsync(user, None));
        Assert.Null(await ReadAsync(user));
    }

    /// <summary>Either one may win. The recipe is then back, with its marker, or gone for good: never both or half.</summary>
    [Fact]
    public async Task A_restore_and_a_removal_at_the_same_time_leave_one_result()
    {
        var user = NewUser("deleted-restore-remove");
        await SaveAsync(NewRecipe(user));
        var id = await MoveAsync(user);
        var found = await FindAsync(user, id);

        var restore = Task.Run(() => Deleted.TryRestoreAsync(user, id, found, Id, None));
        var removal = Task.Run(() => Deleted.RemoveAsync(user, id, None));
        await Task.WhenAll(restore, removal);

        var isBack = (await restore).Status == RestoreStatus.Restored;
        Assert.Equal(isBack, await ReadAsync(user) is not null);
        Assert.Equal(isBack, (await Deleted.FindAsync(user, id, None))?.RestoredAs is not null);
        Assert.Empty(await Deleted.ListAsync(user, None));
    }

    [Fact]
    public async Task What_is_removed_cannot_be_found_or_restored_and_removing_it_again_is_fine()
    {
        var user = NewUser("deleted-remove");
        await SaveWithPhotoAsync(NewRecipe(user), TestJpeg.Photo(1));
        var id = await MoveAsync(user);
        await SaveAsync(NewRecipe(user, "r-2"));
        var other = await MoveAsync(user, "r-2");
        var found = await FindAsync(user, id);

        await Deleted.RemoveAsync(user, id, None);
        await Deleted.RemoveAsync(user, id, None);

        Assert.Null(await Deleted.FindAsync(user, id, None));
        Assert.Equal(other, Assert.Single(await Deleted.ListAsync(user, None)).Id);
        Assert.Equal(RestoreStatus.Changed, (await Deleted.TryRestoreAsync(user, id, found, Id, None)).Status);
        Assert.Null(await ReadAsync(user));
    }

    /// <summary>The same restore again still gets its answer.</summary>
    [Fact]
    public async Task Removing_one_that_was_restored_leaves_the_marker_and_the_recipe()
    {
        var user = NewUser("deleted-remove-marker");
        await SaveAsync(NewRecipe(user));
        var id = await MoveAsync(user);
        Assert.Equal(RestoreStatus.Restored, (await RestoreAsync(user, id)).Status);
        var before = await FindAsync(user, id);

        await Deleted.RemoveAsync(user, id, None);

        Assert.Equal(new RestoredRecipe(Id, NewId: false), before.RestoredAs);
        Assert.Equal(before.RestoredAs, (await FindAsync(user, id)).RestoredAs);
        Assert.NotNull(await ReadAsync(user));
    }

    [Fact]
    public async Task Removing_all_takes_the_markers_too_and_no_recipe()
    {
        var user = NewUser("deleted-all");
        await SaveWithPhotoAsync(NewRecipe(user), TestJpeg.Photo(1));
        var restored = await MoveAsync(user);
        Assert.Equal(RestoreStatus.Restored, (await RestoreAsync(user, restored)).Status);
        await SaveWithPhotoAsync(NewRecipe(user, "r-2"), TestJpeg.Photo(2));
        var kept = await MoveAsync(user, "r-2");

        await Deleted.RemoveAllAsync(user, None);
        await Deleted.RemoveAllAsync(user, None);

        Assert.Null(await Deleted.FindAsync(user, restored, None));
        Assert.Null(await Deleted.FindAsync(user, kept, None));
        Assert.Empty(await Deleted.ListAsync(user, None));
        Assert.NotNull(await ReadAsync(user));
        Assert.Equal(1, await Photos.CountAsync(user, None));
    }

    [Fact]
    public async Task Another_users_id_reaches_nothing()
    {
        var (owner, other) = (NewUser("deleted-owner"), NewUser("deleted-other"));
        await SaveAsync(NewRecipe(owner));
        Assert.Equal(MoveStatus.NotFound, (await Deleted.MoveAsync(other, Id, version: null, Now, None)).Status);
        var id = await MoveAsync(owner);
        var found = await FindAsync(owner, id);

        Assert.Null(await Deleted.FindAsync(other, id, None));
        Assert.Empty(await Deleted.ListAsync(other, None));
        Assert.Equal(RestoreStatus.Changed, (await Deleted.TryRestoreAsync(other, id, found, Id, None)).Status);
        await Deleted.RemoveAsync(other, id, None);
        await Deleted.RemoveAllAsync(other, None);

        Assert.Null(await ReadAsync(other));
        Assert.Equal(id, Assert.Single(await Deleted.ListAsync(owner, None)).Id);
        Assert.Equal(RestoreStatus.Restored, (await RestoreAsync(owner, id)).Status);
    }

    [Fact]
    public async Task A_cancelled_call_changes_nothing()
    {
        var user = NewUser("deleted-cancel");
        await SaveAsync(NewRecipe(user));
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => Deleted.MoveAsync(user, Id, version: null, Now, cancelled.Token));
        Assert.NotNull(await ReadAsync(user));
        Assert.Empty(await Deleted.ListAsync(user, None));

        var id = await MoveAsync(user);
        var found = await FindAsync(user, id);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => Deleted.TryRestoreAsync(user, id, found, Id, cancelled.Token));
        Assert.Null(await ReadAsync(user));
        Assert.Equal(id, Assert.Single(await Deleted.ListAsync(user, None)).Id);
    }
}
