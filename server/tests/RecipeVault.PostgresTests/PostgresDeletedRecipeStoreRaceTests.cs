using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// Deletes, restores and removals of the same recipe at once. In most tests another connection holds what the
/// call needs until the call is seen waiting for it, so the order is the same at every run.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresDeletedRecipeStoreRaceTests(PostgresFixture fixture)
{
    private const string Id = PostgresDeletedRecipeSteps.Id;
    private const string LockRow = "UPDATE recipevault.documents SET updated_at = updated_at WHERE partition = $1 AND id = $2";

    private static readonly CancellationToken None = CancellationToken.None;

    private readonly PostgresDeletedRecipeSteps _steps = new(fixture);

    private PostgresDeletedRecipeStore Deleted => _steps.Deleted;

    private async Task<(string User, string DeletedId, DeletedRecipeFound Found)> NewKeptAsync()
    {
        var user = TestRecipes.NewUserId("deleted-race");
        await _steps.AddAsync(user, photo: TestJpeg.Photo(1));
        var id = await _steps.MoveAsync(user);
        return (user, id, await _steps.FindAsync(user, id));
    }

    /// <summary>Starts the calls one after the other, each once the one before it stands waiting, then lets go of the holder's locks.</summary>
    private async Task InThisOrderAsync(Holder holder, params Func<Task>[] calls)
    {
        var running = new List<Task>();
        foreach (var call in calls)
        {
            running.Add(Task.Run(call));
            await fixture.UntilBlockedAsync(running.Count);
        }

        await holder.CommitAsync();
        await Task.WhenAll(running);
    }

    [Fact]
    public async Task Two_deletes_that_both_wait_for_the_recipe_keep_one_whole_copy()
    {
        var user = TestRecipes.NewUserId("deleted-race");
        await _steps.AddAsync(user, photo: TestJpeg.Photo());
        await using var holder = await Holder.StartAsync(fixture);
        await holder.RunAsync(LockRow, user, Id);
        var outcomes = new MoveOutcome[2];

        await InThisOrderAsync(
            holder, async () => outcomes[0] = await _steps.TryMoveAsync(user), async () => outcomes[1] = await _steps.TryMoveAsync(user));

        Assert.Equal([MoveStatus.Moved, MoveStatus.NotFound], outcomes.Select(o => o.Status));
        Assert.Equal(outcomes[0].DeletedId, Assert.Single(await Deleted.ListAsync(user, None)).Id);
        Assert.Equal(3, await fixture.RowsOfAsync(user));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_delete_behind_an_edit_takes_the_edited_recipe_or_is_refused_when_it_names_a_version(bool conditional)
    {
        var user = TestRecipes.NewUserId("deleted-edit");
        var saved = await _steps.AddAsync(user);
        await using var holder = await Holder.StartAsync(fixture);
        await holder.RunAsync(
            "UPDATE recipevault.documents SET version = '\"theirs\"', body = replace(body, 'Toast', 'Edited') WHERE partition = $1 AND id = $2", user, Id);

        var outcome = await fixture.BehindAsync(holder, () => _steps.TryMoveAsync(user, version: conditional ? saved.Version : null));

        if (conditional)
        {
            Assert.Equal(new MoveOutcome(MoveStatus.Conflict), outcome);
            Assert.Empty(await Deleted.ListAsync(user, None));
            Assert.Equal("Edited", (await _steps.Recipes.GetForUpdateAsync(user, Id, None))!.Recipe.Title);
        }
        else
        {
            Assert.Equal(MoveStatus.Moved, outcome.Status);
            Assert.Equal("Edited", Assert.Single(await Deleted.ListAsync(user, None)).Title);
            Assert.Equal("Edited", (await _steps.FindAsync(user, outcome.DeletedId!)).Content!.Recipe.Title);
            Assert.Null(await _steps.Recipes.GetForUpdateAsync(user, Id, None));
        }
    }

    [Fact]
    public async Task A_delete_behind_a_delete_for_good_keeps_nothing()
    {
        var user = TestRecipes.NewUserId("deleted-gone");
        await _steps.AddAsync(user);
        await using var holder = await Holder.StartAsync(fixture);
        await holder.DeleteAsync(user, Id);

        Assert.Equal(new MoveOutcome(MoveStatus.NotFound), await fixture.BehindAsync(holder, () => _steps.TryMoveAsync(user)));

        Assert.Equal(0, await fixture.RowsOfAsync(user));
    }

    /// <summary>The picture is either in the kept copy, which then names it, or was never saved.</summary>
    [Fact]
    public async Task A_delete_and_a_picture_saved_at_once_keep_both_or_the_recipe_alone()
    {
        for (var round = 0; round < 20; round++)
        {
            var user = TestRecipes.NewUserId("deleted-photo");
            var saved = await _steps.AddAsync(user);
            var photo = TestJpeg.Photo(1);

            await Task.WhenAll(
                Task.Run(() => _steps.Photos.TrySaveAsync(saved.Recipe with { Photo = photo.Hash }, saved.Version, photo, None)),
                Task.Run(() => _steps.MoveAsync(user)));

            var id = Assert.Single(await Deleted.ListAsync(user, None)).Id;
            var content = (await _steps.FindAsync(user, id)).Content!;
            Assert.Equal(content.Recipe.Photo is not null, content.HasPhoto);
            Assert.Equal(content.HasPhoto ? 3 : 2, await fixture.RowsOfAsync(user));
        }
    }

    /// <summary>The marker is written before the recipe is refused, so this also proves that it is taken back.</summary>
    [Theory]
    [InlineData(true, true)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(false, false)]
    public async Task A_restore_behind_a_save_under_its_id_is_refused_only_if_that_is_stored(bool recipe, bool commits)
    {
        var (user, id, found) = await NewKeptAsync();
        var before = await fixture.EverythingOfAsync(user);
        await using var holder = await Holder.StartAsync(fixture);
        await (recipe ? holder.InsertAsync(user, Id, "recipe") : holder.InsertAsync(user, PostgresDeletedRecipeSteps.PhotoIdOf(Id), "photo"));

        var restore = Task.Run(() => Deleted.TryRestoreAsync(user, id, found, Id, None));
        await fixture.UntilBlockedAsync();
        await (commits ? holder.CommitAsync() : holder.DisposeAsync().AsTask());

        Assert.Equal(commits ? RestoreStatus.IdTaken : RestoreStatus.Restored, (await restore).Status);
        if (commits)
        {
            Assert.Equal(4, await fixture.RowsOfAsync(user));
            await fixture.AdminAsync(
                "DELETE FROM recipevault.documents WHERE partition = $1 AND id = $2", user, recipe ? Id : PostgresDeletedRecipeSteps.PhotoIdOf(Id));
            Assert.Equal(before, await fixture.EverythingOfAsync(user));
        }
        else
        {
            Assert.Equal(3, await fixture.RowsOfAsync(user));
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Of_a_restore_and_a_removal_the_first_one_wins_whole(bool restoreFirst)
    {
        var (user, id, found) = await NewKeptAsync();
        await using var holder = await Holder.StartAsync(fixture);
        await holder.RunAsync(LockRow, user, id);
        var status = default(RestoreStatus?);
        Func<Task> restore = async () => status = (await Deleted.TryRestoreAsync(user, id, found, Id, None)).Status;
        Func<Task> removal = () => Deleted.RemoveAsync(user, id, None);

        await InThisOrderAsync(holder, restoreFirst ? [restore, removal] : [removal, restore]);

        Assert.Equal(restoreFirst ? RestoreStatus.Restored : RestoreStatus.Changed, status);
        Assert.Equal(restoreFirst ? new RestoredRecipe(Id, false) : null, (await Deleted.FindAsync(user, id, None))?.RestoredAs);
        Assert.Equal(restoreFirst ? 3 : 0, await fixture.RowsOfAsync(user));
    }

    /// <summary>
    /// The restore began just before the recipe's time ended and the removal just after. The holder does what
    /// the restore does, because that one would be over before the clock could be moved.
    /// </summary>
    [Fact]
    public async Task A_removal_of_an_expired_one_behind_its_restore_leaves_the_marker()
    {
        var (user, id, _) = await NewKeptAsync();
        await using var holder = await Holder.StartAsync(fixture);
        await holder.RunAsync(
            "UPDATE recipevault.documents SET doc_type = 'deleted-restored', body = '{\"recipeId\":\"r-1\",\"newId\":false}' WHERE partition = $1 AND id = $2",
            user, id);
        await holder.DeleteAsync(user, id + "-body");
        await holder.DeleteAsync(user, id + "-photo");
        _steps.Clock.Advance(TimeSpan.FromDays(30));

        await fixture.BehindAsync(holder, async () =>
        {
            await Deleted.RemoveAsync(user, id, None);
            return true;
        });

        Assert.Equal(new RestoredRecipe(Id, false), (await _steps.FindAsync(user, id)).RestoredAs);
    }

    [Fact]
    public async Task Two_restores_of_different_ones_under_one_id_give_it_to_one_and_the_other_stays_whole()
    {
        var (user, first, foundFirst) = await NewKeptAsync();
        await _steps.AddAsync(user, photo: TestJpeg.Photo(2));
        var second = await _steps.MoveAsync(user);
        var foundSecond = await _steps.FindAsync(user, second);
        await using var holder = await Holder.StartAsync(fixture);
        await holder.InsertAsync(user, Id, "recipe");
        var calls = new[]
        {
            Task.Run(() => Deleted.TryRestoreAsync(user, first, foundFirst, Id, None)),
            Task.Run(() => Deleted.TryRestoreAsync(user, second, foundSecond, Id, None)),
        };
        await fixture.UntilBlockedAsync(2);
        await holder.DisposeAsync();

        var outcomes = await Task.WhenAll(calls);

        Assert.Equal([RestoreStatus.Restored, RestoreStatus.IdTaken], outcomes.Select(o => o.Status).Order());
        var kept = Assert.Single(await Deleted.ListAsync(user, None)).Id;
        Assert.Equal(outcomes[0].Status == RestoreStatus.Restored ? second : first, kept);
        Assert.True((await _steps.FindAsync(user, kept)).Content!.HasPhoto);

        // The recipe, its picture and the marker; the other one's three.
        Assert.Equal(6, await fixture.RowsOfAsync(user));
    }

    /// <summary>A restore that commits between the two reads of a find is never seen as half of it.</summary>
    [Fact]
    public async Task Finding_beside_a_restore_gives_the_recipe_or_the_marker()
    {
        for (var round = 0; round < 20; round++)
        {
            var (user, id, found) = await NewKeptAsync();

            var restore = Task.Run(() => Deleted.TryRestoreAsync(user, id, found, Id, None));
            do
            {
                var seen = await _steps.FindAsync(user, id);
                Assert.True(seen.Content is not null ^ seen.RestoredAs is not null);
            }
            while (!restore.IsCompleted);

            Assert.Equal(RestoreStatus.Restored, (await restore).Status);
        }
    }

    [Fact]
    public async Task Removing_all_beside_deletes_and_restores_leaves_nothing_in_part()
    {
        for (var round = 0; round < 20; round++)
        {
            var (user, id, found) = await NewKeptAsync();
            await _steps.AddAsync(user, "r-2", TestJpeg.Photo(2));

            var restore = Task.Run(() => Deleted.TryRestoreAsync(user, id, found, Id, None));
            var move = Task.Run(() => _steps.MoveAsync(user, "r-2"));
            await Task.WhenAll(restore, move, Task.Run(() => Deleted.RemoveAllAsync(user, None)));

            var restored = (await restore).Status == RestoreStatus.Restored;
            Assert.Equal(restored, await _steps.Recipes.GetForUpdateAsync(user, Id, None) is not null);
            Assert.Equal(restored ? 1 : 0, await _steps.Photos.CountAsync(user, None));
            var kept = await Deleted.ListAsync(user, None);
            Assert.DoesNotContain(kept, d => d.Id == id);
            Assert.All(kept, d => Assert.Equal(move.Result, d.Id));
            var marker = await Deleted.FindAsync(user, id, None) is null ? 0 : 1;
            Assert.True(restored || marker == 0);
            Assert.Equal((restored ? 2 : 0) + marker + (kept.Count * 3), await fixture.RowsOfAsync(user));
        }
    }

    /// <summary>The call waits at the last one. What it deleted before is committed, so nobody waits for that.</summary>
    [Fact]
    public async Task Removing_all_works_in_lots_and_holds_no_lock_on_the_earlier_ones()
    {
        var user = TestRecipes.NewUserId("deleted-lots");
        const int count = (2 * PostgresDeletedRecipeRemoval.LotSize) + 5;
        for (var i = 0; i < count; i++)
        {
            await _steps.AddAsync(user, $"r-{i}");
            await _steps.MoveAsync(user, $"r-{i}");
        }

        var last = (await Deleted.ListAsync(user, None)).Select(d => d.Id).Max(StringComparer.Ordinal)!;
        await using var holder = await Holder.StartAsync(fixture);
        await holder.RunAsync(LockRow, user, last);

        var removal = Task.Run(() => Deleted.RemoveAllAsync(user, None));
        await fixture.UntilBlockedAsync();
        Assert.Equal(5, (await Deleted.ListAsync(user, None)).Count);
        await holder.CommitAsync();
        await removal;

        Assert.Equal(0, await fixture.RowsOfAsync(user));
    }
}
