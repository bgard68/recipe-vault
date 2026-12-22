using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// The recipe operations of <see cref="Infrastructure.Cosmos.CosmosRecipeRepository"/> against a
/// real Cosmos DB (the emulator): round trips, list order, optimistic concurrency, atomic imports
/// and per-user isolation through the partition key.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosRecipeRepositoryTests(CosmosEmulatorFixture fixture)
{
    private static readonly CancellationToken None = CancellationToken.None;

    [Fact]
    public async Task Upsert_then_get_round_trips_every_field()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("roundtrip");
        var recipe = TestRecipes.Make(userId, "r-1", title: "Pancakes") with
        {
            Tags = ["sweet", "weekend"],
            Ingredients = [new Ingredient("i-1", "200", "g", "flour"), new Ingredient("i-2", "2", "", "eggs")],
            Steps = ["Mix.", "Fry."],
            Notes = "Rest the batter.",
            SourceUrl = "https://example.com/pancakes",
        };

        await repository.UpsertAsync(recipe, None);
        var read = (await repository.GetForUpdateAsync(userId, "r-1", None))?.Recipe;

        Assert.NotNull(read);
        Assert.Equal(JsonSerializer.Serialize(recipe), JsonSerializer.Serialize(read));
    }

    /// <summary>
    /// The start-up check's read (<see cref="StoreProbe"/>): it must not pass when the container is
    /// missing, which a read of one absent recipe reports just like an absent recipe.
    /// </summary>
    [Fact]
    public async Task The_store_probe_passes_on_the_real_container_and_fails_on_a_missing_one()
    {
        await new StoreProbe(fixture.Repository()).ReadAsync(None);

        var (client, container) = fixture.OwnClient();
        using (client)
        {
            var missing = client.GetContainer(container.Database.Id, "no-such-container");
            var probe = new StoreProbe(new Infrastructure.Cosmos.CosmosRecipeRepository(missing, TimeProvider.System));

            var error = await Assert.ThrowsAsync<CosmosException>(() => probe.ReadAsync(None));

            Assert.Equal(System.Net.HttpStatusCode.NotFound, error.StatusCode);
        }
    }

    [Fact]
    public async Task Upsert_replaces_an_existing_recipe_with_the_same_id()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("upsert");
        await repository.UpsertAsync(TestRecipes.Make(userId, "r-1", title: "Before"), None);

        await repository.UpsertAsync(TestRecipes.Make(userId, "r-1", title: "After"), None);

        var all = (await repository.ListVersionedByUserAsync(userId, None)).Recipes();
        Assert.Equal("After", Assert.Single(all).Title);
    }

    [Fact]
    public async Task List_is_newest_updatedAt_first()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("order");
        await repository.UpsertAsync(TestRecipes.Make(userId, "middle", updatedAt: "2025-02-01T00:00:00.000Z"), None);
        await repository.UpsertAsync(TestRecipes.Make(userId, "newest", updatedAt: "2025-03-01T00:00:00.000Z"), None);
        await repository.UpsertAsync(TestRecipes.Make(userId, "oldest", updatedAt: "2025-01-01T00:00:00.000Z"), None);

        var listed = (await repository.ListVersionedByUserAsync(userId, None)).Recipes();

        Assert.Equal(["newest", "middle", "oldest"], listed.Select(r => r.Id));
    }

    [Fact]
    public async Task Replace_with_the_current_version_saves_and_issues_a_new_version()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("replace");
        await repository.UpsertAsync(TestRecipes.Make(userId, "r-1", title: "Before"), None);
        var read = await repository.GetForUpdateAsync(userId, "r-1", None);

        var outcome = await repository.ReplaceAsync(read!.Recipe with { Title = "After" }, read.Version, None);

        Assert.Equal(ReplaceStatus.Replaced, outcome.Status);
        var reread = await repository.GetForUpdateAsync(userId, "r-1", None);
        Assert.Equal("After", reread!.Recipe.Title);
        Assert.NotEqual(read.Version, reread.Version);
    }

    [Fact]
    public async Task Replace_with_a_stale_version_is_a_conflict_and_keeps_the_newer_change()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("stale");
        await repository.UpsertAsync(TestRecipes.Make(userId, "r-1", title: "Original"), None);
        var first = await repository.GetForUpdateAsync(userId, "r-1", None);
        var second = await repository.GetForUpdateAsync(userId, "r-1", None);
        Assert.Equal(ReplaceStatus.Replaced, (await repository.ReplaceAsync(second!.Recipe with { Title = "Theirs" }, second.Version, None)).Status);

        var outcome = await repository.ReplaceAsync(first!.Recipe with { Title = "Mine" }, first.Version, None);

        Assert.Equal(ReplaceStatus.Conflict, outcome.Status);
        Assert.Equal("Theirs", (await repository.GetForUpdateAsync(userId, "r-1", None))!.Recipe.Title);
    }

    [Fact]
    public async Task Replace_after_the_recipe_was_deleted_is_not_found_and_does_not_resurrect_it()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("gone");
        await repository.UpsertAsync(TestRecipes.Make(userId, "r-1"), None);
        var read = await repository.GetForUpdateAsync(userId, "r-1", None);
        Assert.True(await repository.DeleteAsync(userId, "r-1", None));

        var outcome = await repository.ReplaceAsync(read!.Recipe with { Title = "Edited" }, read.Version, None);

        Assert.Equal(ReplaceStatus.NotFound, outcome.Status);
        Assert.Null(await repository.GetForUpdateAsync(userId, "r-1", None));
    }

    [Fact]
    public async Task Upsert_and_replace_return_the_documents_etag_as_a_strong_entity_tag()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("etag");

        var saved = await repository.UpsertAsync(TestRecipes.Make(userId, "r-1", title: "Before"), None);
        // Sent to browsers as the ETag header unchanged, so it must already be a quoted strong tag.
        Assert.Matches("^\"[\\x21\\x23-\\x7E]*\"$", saved.Version);
        Assert.Equal(saved.Version, (await repository.GetForUpdateAsync(userId, "r-1", None))!.Version);

        var replaced = await repository.ReplaceAsync(saved.Recipe with { Title = "After" }, saved.Version, None);
        Assert.Equal(ReplaceStatus.Replaced, replaced.Status);
        Assert.NotEqual(saved.Version, replaced.Version);
        Assert.Equal(replaced.Version, (await repository.GetForUpdateAsync(userId, "r-1", None))!.Version);
    }

    [Fact]
    public async Task Conditional_replace_with_the_etag_another_writer_replaced_is_a_conflict()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("cond-replace");
        var saved = await repository.UpsertAsync(TestRecipes.Make(userId, "r-1", title: "Original"), None);
        var theirs = await repository.ReplaceAsync(saved.Recipe with { Title = "Theirs" }, saved.Version, None);

        var mine = await repository.ReplaceAsync(saved.Recipe with { Title = "Mine" }, saved.Version, None);

        Assert.Equal(ReplaceStatus.Conflict, mine.Status);
        var stored = await repository.GetForUpdateAsync(userId, "r-1", None);
        Assert.Equal("Theirs", stored!.Recipe.Title);
        Assert.Equal(theirs.Version, stored.Version);
    }

    [Fact]
    public async Task Conditional_delete_with_a_stale_etag_is_a_conflict_and_deletes_nothing()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("cond-delete-stale");
        var saved = await repository.UpsertAsync(TestRecipes.Make(userId, "r-1", title: "Original"), None);
        await repository.ReplaceAsync(saved.Recipe with { Title = "Theirs" }, saved.Version, None);

        var outcome = await repository.DeleteIfMatchAsync(userId, "r-1", saved.Version, None);

        Assert.Equal(DeleteStatus.Conflict, outcome);
        Assert.Equal("Theirs", (await repository.GetForUpdateAsync(userId, "r-1", None))!.Recipe.Title);
    }

    [Fact]
    public async Task Conditional_delete_with_the_current_etag_deletes_and_then_is_not_found()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("cond-delete");
        var saved = await repository.UpsertAsync(TestRecipes.Make(userId, "r-1"), None);

        Assert.Equal(DeleteStatus.NotFound, await repository.DeleteIfMatchAsync(TestRecipes.NewUserId("other"), "r-1", saved.Version, None));
        Assert.Equal(DeleteStatus.Deleted, await repository.DeleteIfMatchAsync(userId, "r-1", saved.Version, None));
        Assert.Null(await repository.GetForUpdateAsync(userId, "r-1", None));
        Assert.Equal(DeleteStatus.NotFound, await repository.DeleteIfMatchAsync(userId, "r-1", saved.Version, None));
    }

    [Fact]
    public async Task AddRange_saves_every_recipe()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("import");

        await repository.AddRangeAsync(userId, [TestRecipes.Make(userId, "a"), TestRecipes.Make(userId, "b"), TestRecipes.Make(userId, "c")], None);

        var ids = (await repository.ListVersionedByUserAsync(userId, None)).Recipes().Select(r => r.Id).Order(StringComparer.Ordinal);
        Assert.Equal(["a", "b", "c"], ids);
    }

    [Fact]
    public async Task AddRange_is_atomic_when_one_id_already_exists_nothing_is_saved()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("atomic");
        await repository.UpsertAsync(TestRecipes.Make(userId, "taken", title: "Already here"), None);
        var batch = new[] { TestRecipes.Make(userId, "new-1"), TestRecipes.Make(userId, "taken", title: "Clash"), TestRecipes.Make(userId, "new-2") };

        var failure = await Assert.ThrowsAsync<Infrastructure.Cosmos.CosmosBatchException>(() => repository.AddRangeAsync(userId, batch, None));
        Assert.Equal(System.Net.HttpStatusCode.Conflict, failure.StatusCode);

        var stored = Assert.Single((await repository.ListVersionedByUserAsync(userId, None)).Recipes());
        Assert.Equal("taken", stored.Id);
        Assert.Equal("Already here", stored.Title);
    }

    [Fact]
    public async Task One_user_cannot_get_update_delete_or_list_another_users_recipe()
    {
        var repository = fixture.Repository();
        var alice = TestRecipes.NewUserId("alice");
        var bob = TestRecipes.NewUserId("bob");
        await repository.UpsertAsync(TestRecipes.Make(alice, "r-1", title: "Alice's"), None);
        var aliceCopy = await repository.GetForUpdateAsync(alice, "r-1", None);

        Assert.Null(await repository.GetForUpdateAsync(bob, "r-1", None));
        Assert.False(await repository.DeleteAsync(bob, "r-1", None));
        Assert.Empty((await repository.ListVersionedByUserAsync(bob, None)).Recipes());
        var replaceAsBob = await repository.ReplaceAsync(aliceCopy!.Recipe with { UserId = bob, Title = "Bob's" }, aliceCopy.Version, None);
        Assert.Equal(ReplaceStatus.NotFound, replaceAsBob.Status);

        var stillAlices = (await repository.GetForUpdateAsync(alice, "r-1", None))?.Recipe;
        Assert.Equal("Alice's", stillAlices!.Title);
        Assert.Equal(alice, stillAlices.UserId);
    }

    [Fact]
    public async Task The_same_id_under_two_users_is_two_separate_recipes()
    {
        var repository = fixture.Repository();
        var alice = TestRecipes.NewUserId("alice");
        var bob = TestRecipes.NewUserId("bob");
        await repository.UpsertAsync(TestRecipes.Make(alice, "shared-id", title: "Alice's"), None);
        await repository.UpsertAsync(TestRecipes.Make(bob, "shared-id", title: "Bob's"), None);

        Assert.True(await repository.DeleteAsync(bob, "shared-id", None));

        Assert.Equal("Alice's", (await repository.GetForUpdateAsync(alice, "shared-id", None))!.Recipe.Title);
        Assert.Null(await repository.GetForUpdateAsync(bob, "shared-id", None));
    }

    [Fact]
    public async Task A_null_link_is_left_out_of_the_stored_document()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("nulls");
        await repository.UpsertAsync(TestRecipes.Make(userId, "r-1") with { ImageUrl = null, SourceUrl = null }, None);

        using var response = await fixture.Container.ReadItemStreamAsync("r-1", new PartitionKey(userId));
        response.EnsureSuccessStatusCode();
        using var document = await JsonDocument.ParseAsync(response.Content);

        Assert.False(document.RootElement.TryGetProperty("imageUrl", out _));
        Assert.False(document.RootElement.TryGetProperty("sourceUrl", out _));
        Assert.Equal(userId, document.RootElement.GetProperty("userId").GetString());
    }
}
