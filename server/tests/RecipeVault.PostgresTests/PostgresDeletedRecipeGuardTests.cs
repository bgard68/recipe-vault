using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// The guards of the deleted recipes that only matter when something rare happens: the same ids in two
/// accounts, a version kept twice, and a restore at the very moment the recipe expires.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresDeletedRecipeGuardTests(PostgresFixture fixture)
{
    private const string Id = PostgresDeletedRecipeSteps.Id;

    private static readonly CancellationToken None = CancellationToken.None;

    private readonly PostgresDeletedRecipeSteps _steps = new(fixture);

    private PostgresDeletedRecipeStore Deleted => _steps.Deleted;

    private Task DeleteRowAsync(string userId, string id) =>
        fixture.AdminAsync("DELETE FROM recipevault.documents WHERE partition = $1 AND id = $2", userId, id);

    /// <summary>Gives another account a document of every id that the first one has.</summary>
    private async Task<string> WithTheSameIdsAsync(string userId)
    {
        var twin = TestRecipes.NewUserId("twin");
        await fixture.AdminAsync(
            """
            INSERT INTO recipevault.documents (partition, id, doc_type, body, data, sort_key, version, updated_at, expires_at)
            SELECT $2, id, doc_type, body, data, sort_key, version, updated_at, expires_at FROM recipevault.documents WHERE partition = $1
            """,
            userId, twin);
        return twin;
    }

    [Theory]
    [InlineData("remove")]
    [InlineData("remove what has no header")]
    [InlineData("remove all")]
    [InlineData("restore")]
    public async Task Another_account_with_the_same_ids_keeps_all_of_its_documents(string call)
    {
        var (me, _, kept) = await _steps.WithAllFourKindsAsync("me");
        var twin = await WithTheSameIdsAsync(me);
        var before = await fixture.EverythingOfAsync(twin);
        var mine = await fixture.RowsOfAsync(me);
        Assert.Equal(6, mine);

        switch (call)
        {
            case "remove":
                await Deleted.RemoveAsync(me, kept, None);
                break;
            case "remove what has no header":
                await DeleteRowAsync(me, kept);
                await Deleted.RemoveAsync(me, kept, None);
                break;
            case "remove all":
                await Deleted.RemoveAllAsync(me, None);
                break;
            default:
                Assert.Equal(RestoreStatus.Restored, (await _steps.RestoreAsync(me, kept, "r-kept")).Status);
                break;
        }

        // What is left: the other recipe with its picture, and the marker unless all were removed. A restore
        // turns three documents into three.
        Assert.Equal(call switch { "restore" => 6, "remove all" => 2, _ => 3 }, await fixture.RowsOfAsync(me));
        Assert.Equal(before, await fixture.EverythingOfAsync(twin));
    }

    /// <summary>
    /// The store never gives a version twice, so the test puts the recipe back at the one that is kept.
    /// Whichever part of the kept copy is still there, the recipe must not be deleted.
    /// </summary>
    [Theory]
    [InlineData("")]
    [InlineData("-body")]
    [InlineData("-photo")]
    public async Task A_version_that_is_kept_already_is_not_deleted_again(string onlyPart)
    {
        var user = TestRecipes.NewUserId("kept-twice");
        var saved = await _steps.AddAsync(user, photo: TestJpeg.Photo(1));
        var first = await _steps.MoveAsync(user);
        foreach (var part in new[] { "", "-body", "-photo" }.Where(part => part != onlyPart))
        {
            await DeleteRowAsync(user, first + part);
        }

        await _steps.AddAsync(user, photo: TestJpeg.Photo(1));
        await fixture.AdminAsync("UPDATE recipevault.documents SET version = $3 WHERE partition = $1 AND id = $2", user, Id, saved.Version);
        var before = await fixture.EverythingOfAsync(user);

        await Assert.ThrowsAsync<InvalidOperationException>(() => _steps.TryMoveAsync(user));

        Assert.Equal(before, await fixture.EverythingOfAsync(user));
    }

    /// <summary>
    /// The clock goes on by a millisecond each time it is read, and each round begins a millisecond earlier,
    /// so the recipe expires before, between and after all the steps of the restore.
    /// </summary>
    [Fact]
    public async Task A_recipe_that_expires_during_its_restore_comes_back_with_its_picture_or_not_at_all()
    {
        var seen = new HashSet<RestoreStatus>();
        for (var milliseconds = 0; milliseconds < 20; milliseconds++)
        {
            var steps = new PostgresDeletedRecipeSteps(fixture);
            var user = TestRecipes.NewUserId("expires");
            await steps.AddAsync(user, photo: TestJpeg.Photo(1));
            var id = await steps.MoveAsync(user);
            var found = await steps.FindAsync(user, id);
            var before = await fixture.EverythingOfAsync(user);
            steps.Clock.Advance(TimeSpan.FromDays(30) - TimeSpan.FromMilliseconds(milliseconds));

            steps.Clock.AutoAdvanceAmount = TimeSpan.FromMilliseconds(1);
            var status = (await steps.Deleted.TryRestoreAsync(user, id, found, Id, None)).Status;
            steps.Clock.AutoAdvanceAmount = TimeSpan.Zero;

            seen.Add(status);
            if (status == RestoreStatus.Restored)
            {
                Assert.Equal(TestJpeg.Photo(1).Hash, (await steps.Photos.GetAsync(user, Id, None))?.Hash);
                Assert.Equal(3, await fixture.RowsOfAsync(user));
            }
            else
            {
                Assert.Equal(before, await fixture.EverythingOfAsync(user));
            }
        }

        Assert.Equal([RestoreStatus.Restored, RestoreStatus.Changed], seen.OrderBy(status => status != RestoreStatus.Restored));
    }

    /// <summary>
    /// The restore has begun and waits for a recipe under its id, and only then does the kept one expire. A
    /// removal no longer sees the header, so nothing but the lock on the body makes it wait for the restore.
    /// </summary>
    [Fact]
    public async Task A_removal_waits_at_the_body_for_a_restore_that_began_before_the_recipe_expired()
    {
        var user = TestRecipes.NewUserId("body-lock");
        await _steps.AddAsync(user, photo: TestJpeg.Photo(1));
        var id = await _steps.MoveAsync(user);
        var found = await _steps.FindAsync(user, id);
        _steps.Clock.Advance(TimeSpan.FromDays(30) - TimeSpan.FromMilliseconds(1));
        await using var holder = await Holder.StartAsync(fixture);
        await holder.InsertAsync(user, Id, "recipe");

        var restore = Task.Run(() => Deleted.TryRestoreAsync(user, id, found, Id, None));
        await fixture.UntilBlockedAsync();
        Assert.Equal(
            id + "-photo",
            await fixture.AdminValueAsync<string>(
                """
                SELECT coalesce(string_agg(id::text, ' '), 'none')
                FROM (SELECT id FROM recipevault.documents WHERE partition = $1 FOR UPDATE SKIP LOCKED) AS unlocked
                """,
                user));
        _steps.Clock.Advance(TimeSpan.FromMilliseconds(1));
        var removal = Task.Run(() => Deleted.RemoveAsync(user, id, None));
        await fixture.UntilBlockedAsync(2);
        await holder.DisposeAsync();

        Assert.Equal(RestoreStatus.Restored, (await restore).Status);
        await removal;
        Assert.Equal(new RestoredRecipe(Id, false), (await _steps.FindAsync(user, id)).RestoredAs);
        Assert.Equal(TestJpeg.Photo(1).Hash, (await _steps.Photos.GetAsync(user, Id, None))?.Hash);
    }
}
