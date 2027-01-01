using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;
using Xunit;

namespace RecipeVault.Tests;

/// <summary>
/// What every <see cref="IRecipeRepository"/> must do, run as the same assertions against each
/// store: the in-memory fake every service and API test stands on (InMemoryRecipeRepositoryContractTests),
/// the local-file store (LocalFileRecipeRepositoryContractTests) and Cosmos DB through the emulator
/// (CosmosRecipeRepositoryContractTests, linked into the Cosmos test project). A fake that passes
/// these behaves like the real stores where the services depend on it; when it does not, the fake
/// is fixed, never this contract.
/// <para>
/// Every test uses fresh user ids, so a store shared between tests (the Cosmos container) is fine.
/// Versions are compared only with each other: what a version looks like inside is each store's own
/// business (an ETag for Cosmos, a content hash for the others), beyond being a quoted strong tag.
/// </para>
/// </summary>
public abstract class RecipeRepositoryContract
{
    protected static readonly CancellationToken None = CancellationToken.None;

    /// <summary>The store under test; one per test.</summary>
    protected abstract IRecipeRepository Store { get; }

    /// <summary>
    /// Writes the store's own non-recipe records for <paramref name="userId"/> -- the "samples
    /// added" marker, and in Cosmos DB an Idempotency-Key record -- and returns the ids they use
    /// where those share the recipes' id space, which no recipe operation may reach.
    /// </summary>
    protected virtual async Task<IReadOnlyList<string>> AddNonRecipeRecordsAsync(string userId)
    {
        Assert.True(await Store.SeedSamplesOnceAsync(userId, [], None));
        return ["samples-marker"];
    }

    protected static string NewUser(string label) => $"{label}-{Guid.NewGuid():N}";

    protected static Recipe Make(string userId, string id, string title = "Toast", string updatedAt = "2025-01-01T00:00:00.000Z") =>
        new(
            Id: id,
            UserId: userId,
            Title: title,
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
            UpdatedAt: updatedAt);

    [Fact]
    public async Task One_user_cannot_get_update_delete_list_or_count_another_users_recipe()
    {
        var owner = NewUser("owner");
        var intruder = NewUser("intruder");
        var saved = await Store.UpsertAsync(Make(owner, "r-1", "Mine"), None);

        Assert.Null(await Store.GetForUpdateAsync(intruder, "r-1", None));
        Assert.Empty(await Store.GetManyAsync(intruder, ["r-1"], None));
        Assert.Empty(await Store.ListVersionedByUserAsync(intruder, None));
        Assert.Equal(0, await Store.CountByUserAsync(intruder, None));
        Assert.Equal(
            ReplaceStatus.NotFound,
            (await Store.ReplaceAsync(Make(intruder, "r-1", "Stolen"), saved.Version, None)).Status);
        Assert.False(await Store.DeleteAsync(intruder, "r-1", None));
        Assert.Equal(DeleteStatus.NotFound, await Store.DeleteIfMatchAsync(intruder, "r-1", saved.Version, None));

        // Nothing the intruder did reached the owner's recipe, or created one for the intruder.
        var mine = await Store.GetForUpdateAsync(owner, "r-1", None);
        Assert.Equal("Mine", mine!.Recipe.Title);
        Assert.Equal(saved.Version, mine.Version);
        Assert.Equal(0, await Store.CountByUserAsync(intruder, None));
    }

    [Fact]
    public async Task The_same_id_under_two_users_is_two_separate_recipes()
    {
        var first = NewUser("first");
        var second = NewUser("second");
        await Store.UpsertAsync(Make(first, "shared", "First's"), None);
        await Store.UpsertAsync(Make(second, "shared", "Second's"), None);

        Assert.True(await Store.DeleteAsync(first, "shared", None));

        Assert.Null(await Store.GetForUpdateAsync(first, "shared", None));
        Assert.Equal("Second's", (await Store.GetForUpdateAsync(second, "shared", None))!.Recipe.Title);
    }

    [Fact]
    public async Task The_list_is_newest_updatedAt_first()
    {
        var user = NewUser("order");
        await Store.UpsertAsync(Make(user, "middle", updatedAt: "2025-02-01T00:00:00.000Z"), None);
        await Store.UpsertAsync(Make(user, "oldest", updatedAt: "2025-01-01T00:00:00.000Z"), None);
        await Store.UpsertAsync(Make(user, "newest", updatedAt: "2025-03-01T00:00:00.000Z"), None);

        Assert.Equal(["newest", "middle", "oldest"], (await Store.ListVersionedByUserAsync(user, None)).Select(v => v.Recipe.Id));
    }

    [Fact]
    public async Task Every_write_issues_a_new_strong_version_that_a_read_then_sees()
    {
        var user = NewUser("versions");
        var created = await Store.UpsertAsync(Make(user, "r-1", "One"), None);
        Assert.Equal(created.Version, (await Store.GetForUpdateAsync(user, "r-1", None))!.Version);
        AssertStrongTag(created.Version);

        var upserted = await Store.UpsertAsync(Make(user, "r-1", "Two"), None);
        Assert.NotEqual(created.Version, upserted.Version);

        var replaced = await Store.ReplaceAsync(Make(user, "r-1", "Three"), upserted.Version, None);
        Assert.Equal(ReplaceStatus.Replaced, replaced.Status);
        Assert.NotEqual(upserted.Version, replaced.Version);
        AssertStrongTag(replaced.Version!);

        var read = await Store.GetForUpdateAsync(user, "r-1", None);
        Assert.Equal(replaced.Version, read!.Version);
        Assert.Equal("Three", read.Recipe.Title);
    }

    [Fact]
    public async Task The_version_alone_is_the_one_a_read_gives_and_null_where_that_finds_nothing()
    {
        var user = NewUser("version-alone");
        var created = await Store.UpsertAsync(Make(user, "r-1", "One"), None);
        await AssertSameAsync(user, "r-1", created.Version);
        var replaced = await Store.ReplaceAsync(Make(user, "r-1", "Two"), created.Version, None);
        await AssertSameAsync(user, "r-1", replaced.Version);

        await AssertSameAsync(NewUser("intruder"), "r-1", null);
        await AssertSameAsync(user, "never-saved", null);
        foreach (var reserved in await AddNonRecipeRecordsAsync(user))
        {
            await AssertSameAsync(user, reserved, null);
        }

        Assert.True(await Store.DeleteAsync(user, "r-1", None));
        await AssertSameAsync(user, "r-1", null);

        async Task AssertSameAsync(string userId, string id, string? expected)
        {
            Assert.Equal(expected, (await Store.GetForUpdateAsync(userId, id, None))?.Version);
            Assert.Equal(expected, await Store.GetVersionAsync(userId, id, None));
        }
    }

    [Fact]
    public async Task A_replace_with_a_stale_version_is_a_conflict_and_keeps_the_newer_change()
    {
        var user = NewUser("stale-replace");
        var original = await Store.UpsertAsync(Make(user, "r-1", "Original"), None);
        var newer = await Store.ReplaceAsync(Make(user, "r-1", "Newer"), original.Version, None);

        var stale = await Store.ReplaceAsync(Make(user, "r-1", "Stale"), original.Version, None);

        Assert.Equal(ReplaceStatus.Conflict, stale.Status);
        var read = await Store.GetForUpdateAsync(user, "r-1", None);
        Assert.Equal("Newer", read!.Recipe.Title);
        Assert.Equal(newer.Version, read.Version);
    }

    [Fact]
    public async Task A_replace_of_a_recipe_that_never_existed_is_not_found_and_creates_nothing()
    {
        var user = NewUser("replace-missing");

        var outcome = await Store.ReplaceAsync(Make(user, "ghost"), "\"any\"", None);

        Assert.Equal(ReplaceStatus.NotFound, outcome.Status);
        Assert.Null(await Store.GetForUpdateAsync(user, "ghost", None));
        Assert.Equal(0, await Store.CountByUserAsync(user, None));
    }

    [Fact]
    public async Task A_conditional_delete_is_conflict_when_stale_deleted_when_current_and_not_found_when_missing()
    {
        var user = NewUser("delete-if-match");
        var original = await Store.UpsertAsync(Make(user, "r-1", "Original"), None);
        var newer = await Store.ReplaceAsync(Make(user, "r-1", "Newer"), original.Version, None);

        Assert.Equal(DeleteStatus.Conflict, await Store.DeleteIfMatchAsync(user, "r-1", original.Version, None));
        Assert.Equal("Newer", (await Store.GetForUpdateAsync(user, "r-1", None))!.Recipe.Title);

        Assert.Equal(DeleteStatus.Deleted, await Store.DeleteIfMatchAsync(user, "r-1", newer.Version!, None));
        Assert.Null(await Store.GetForUpdateAsync(user, "r-1", None));
        Assert.Equal(DeleteStatus.NotFound, await Store.DeleteIfMatchAsync(user, "r-1", newer.Version!, None));
        Assert.False(await Store.DeleteAsync(user, "r-1", None));
    }

    [Fact]
    public async Task A_deleted_recipe_is_never_resurrected_by_a_replace_with_its_old_version()
    {
        var user = NewUser("resurrect");
        var saved = await Store.UpsertAsync(Make(user, "r-1"), None);
        Assert.True(await Store.DeleteAsync(user, "r-1", None));

        var outcome = await Store.ReplaceAsync(Make(user, "r-1", "Back from the dead"), saved.Version, None);

        Assert.Equal(ReplaceStatus.NotFound, outcome.Status);
        Assert.Null(await Store.GetForUpdateAsync(user, "r-1", None));
        Assert.Empty((await Store.ListVersionedByUserAsync(user, None)).Recipes());
        Assert.Empty(await Store.GetManyAsync(user, ["r-1"], None));
        Assert.Equal(0, await Store.CountByUserAsync(user, None));
    }

    [Fact]
    public async Task List_get_many_add_range_and_restore_give_the_versions_a_point_read_gives()
    {
        var user = NewUser("multi");
        var added = await Store.AddRangeAsync(user, [Make(user, "a", "A"), Make(user, "b", "B")], None);
        var keyed = await Store.AddRangeIfAbsentAsync(user, [Make(user, "c", "C")], None);
        var restored = await Store.RestoreSamplesAsync(user, [Make(user, "sample-1", "S1"), Make(user, "sample-2", "S2")], None);

        await AssertMatchesPointReads(user, added, ["a", "b"]);
        await AssertMatchesPointReads(user, keyed!, ["c"]);
        await AssertMatchesPointReads(user, restored, ["sample-1", "sample-2"]);

        // In the order asked for, missing ids left out.
        var many = await Store.GetManyAsync(user, ["sample-2", "missing", "b", "a"], None);
        await AssertMatchesPointReads(user, many, ["sample-2", "b", "a"]);

        var listed = await Store.ListVersionedByUserAsync(user, None);
        // Every recipe written, and newest updatedAt first.
        Assert.Equal(
            added.Concat(keyed!).Concat(restored).Select(v => v.Recipe.Id).Order(StringComparer.Ordinal),
            listed.Select(v => v.Recipe.Id).Order(StringComparer.Ordinal));
        Assert.Equal(
            listed.OrderByDescending(v => v.Recipe.UpdatedAt, StringComparer.Ordinal).Select(v => v.Recipe.Id),
            listed.Select(v => v.Recipe.Id));
        Assert.Equal(5, listed.Count);
        await AssertMatchesPointReads(user, listed, listed.Select(v => v.Recipe.Id).ToList());
    }

    [Fact]
    public async Task Add_range_is_all_or_nothing_when_one_id_already_exists()
    {
        var user = NewUser("atomic");
        var existing = await Store.UpsertAsync(Make(user, "b", "Existing"), None);

        await Assert.ThrowsAnyAsync<InvalidOperationException>(
            () => Store.AddRangeAsync(user, [Make(user, "a"), Make(user, "b", "Imported"), Make(user, "c")], None));

        Assert.Null(await Store.GetForUpdateAsync(user, "a", None));
        Assert.Null(await Store.GetForUpdateAsync(user, "c", None));
        var kept = await Store.GetForUpdateAsync(user, "b", None);
        Assert.Equal("Existing", kept!.Recipe.Title);
        Assert.Equal(existing.Version, kept.Version);
        Assert.Equal(1, await Store.CountByUserAsync(user, None));
    }

    [Fact]
    public async Task Add_range_refuses_a_recipe_owned_by_another_user_and_writes_nothing()
    {
        var user = NewUser("owner-check");
        var other = NewUser("other");

        await Assert.ThrowsAsync<ArgumentException>(
            () => Store.AddRangeAsync(user, [Make(user, "a"), Make(other, "b")], None));

        Assert.Equal(0, await Store.CountByUserAsync(user, None));
        Assert.Equal(0, await Store.CountByUserAsync(other, None));
    }

    [Fact]
    public async Task Add_range_if_absent_writes_nothing_when_any_id_is_taken()
    {
        var user = NewUser("if-absent");
        await Store.UpsertAsync(Make(user, "taken", "Kept"), None);

        var outcome = await Store.AddRangeIfAbsentAsync(user, [Make(user, "new"), Make(user, "taken", "Overwrite")], None);

        Assert.Null(outcome);
        Assert.Null(await Store.GetForUpdateAsync(user, "new", None));
        Assert.Equal("Kept", (await Store.GetForUpdateAsync(user, "taken", None))!.Recipe.Title);
    }

    [Fact]
    public async Task Count_is_the_users_recipes_only_and_leaves_out_the_stores_own_records()
    {
        var user = NewUser("count");
        Assert.Equal(0, await Store.CountByUserAsync(user, None));

        await Store.AddRangeAsync(user, [Make(user, "a"), Make(user, "b")], None);
        await AddNonRecipeRecordsAsync(user);
        await Store.UpsertAsync(Make(NewUser("other"), "c"), None);

        Assert.Equal(2, await Store.CountByUserAsync(user, None));
        Assert.Equal(2, (await Store.ListVersionedByUserAsync(user, None)).Recipes().Count);
    }

    /// <summary>
    /// 99 recipes of 5,000 'é' of notes: about 3 MB as stored, over
    /// <see cref="RecipeBatchLimit.MaxBatchBytes"/>, and few enough that every batch -- a restore
    /// shares its 100 operations with the samples marker -- is refused for its size alone. Refused
    /// before anything is written, by every all-or-nothing batch; a refused restore does not record
    /// the samples marker either.
    /// </summary>
    [Fact]
    public async Task A_batch_over_the_size_limit_is_refused_before_anything_is_written()
    {
        var user = NewUser("too-large");
        var recipes = Enumerable.Range(1, 99)
            .Select(i => Make(user, $"r-{i}") with { Notes = new string('é', 5000) })
            .ToList();

        await Assert.ThrowsAsync<RecipeBatchTooLargeException>(() => Store.AddRangeAsync(user, recipes, None));
        await Assert.ThrowsAsync<RecipeBatchTooLargeException>(() => Store.AddRangeIfAbsentAsync(user, recipes, None));
        await Assert.ThrowsAsync<RecipeBatchTooLargeException>(() => Store.RestoreSamplesAsync(user, recipes, None));

        Assert.Equal(0, await Store.CountByUserAsync(user, None));
        Assert.True(await Store.SeedSamplesOnceAsync(user, [], None));
    }

    /// <summary>
    /// An update's body may be 1 MiB, and text that is 3 bytes a character there is 6 as stored:
    /// 340,000 of them pass Cosmos DB's 2 MB item limit. Refused before it is sent, as a batch is.
    /// </summary>
    [Fact]
    public async Task An_update_too_large_to_store_is_refused_and_the_recipe_is_unchanged()
    {
        var user = NewUser("too-large-update");
        var saved = await Store.UpsertAsync(Make(user, "r-1"), None);

        await Assert.ThrowsAsync<RecipeTooLargeException>(
            () => Store.ReplaceAsync(saved.Recipe with { Notes = new string('\u6599', 340_000) }, saved.Version, None));

        Assert.Equal(saved.Version, (await Store.GetForUpdateAsync(user, "r-1", None))!.Version);
    }

    [Fact]
    public async Task The_stores_own_records_are_unreachable_by_every_recipe_operation()
    {
        var user = NewUser("reserved");
        var reserved = await AddNonRecipeRecordsAsync(user);
        Assert.NotEmpty(reserved);

        foreach (var id in reserved)
        {
            Assert.Null(await Store.GetForUpdateAsync(user, id, None));
            Assert.Empty(await Store.GetManyAsync(user, [id], None));
            Assert.Equal(ReplaceStatus.NotFound, (await Store.ReplaceAsync(Make(user, id), "\"any\"", None)).Status);
            Assert.Equal(DeleteStatus.NotFound, await Store.DeleteIfMatchAsync(user, id, "\"any\"", None));
            Assert.False(await Store.DeleteAsync(user, id, None));
        }

        Assert.Empty(await Store.ListVersionedByUserAsync(user, None));

        // The marker survived all of that: the samples are still not added a second time.
        Assert.False(await Store.SeedSamplesOnceAsync(user, [Make(user, "late-sample")], None));
        Assert.Null(await Store.GetForUpdateAsync(user, "late-sample", None));
    }

    [Fact]
    public async Task Seeding_adds_only_missing_samples_never_overwrites_and_happens_once()
    {
        var user = NewUser("seed");
        await Store.UpsertAsync(Make(user, "sample-1", "Edited by the user"), None);

        Assert.True(await Store.SeedSamplesOnceAsync(user, [Make(user, "sample-1", "Original 1"), Make(user, "sample-2", "Original 2")], None));
        Assert.Equal("Edited by the user", (await Store.GetForUpdateAsync(user, "sample-1", None))!.Recipe.Title);
        Assert.Equal("Original 2", (await Store.GetForUpdateAsync(user, "sample-2", None))!.Recipe.Title);

        Assert.True(await Store.DeleteAsync(user, "sample-2", None));
        Assert.False(await Store.SeedSamplesOnceAsync(user, [Make(user, "sample-2", "Original 2")], None));
        Assert.Null(await Store.GetForUpdateAsync(user, "sample-2", None));
    }

    [Fact]
    public async Task Concurrent_writes_are_all_kept()
    {
        var user = NewUser("concurrent");

        await Task.WhenAll(Enumerable.Range(0, 20).Select(i => Store.UpsertAsync(Make(user, $"r-{i}"), None)));

        Assert.Equal(20, await Store.CountByUserAsync(user, None));
        Assert.Equal(
            Enumerable.Range(0, 20).Select(i => $"r-{i}").Order(StringComparer.Ordinal),
            (await Store.ListVersionedByUserAsync(user, None)).Recipes().Select(r => r.Id).Order(StringComparer.Ordinal));
    }

    private async Task AssertMatchesPointReads(string userId, IReadOnlyList<VersionedRecipe> recipes, IReadOnlyList<string> expectedIds)
    {
        Assert.Equal(expectedIds, recipes.Select(v => v.Recipe.Id));
        foreach (var recipe in recipes)
        {
            var read = await Store.GetForUpdateAsync(userId, recipe.Recipe.Id, None);
            Assert.NotNull(read);
            Assert.Equal(read.Version, recipe.Version);
            Assert.Equal(read.Recipe.Title, recipe.Recipe.Title);
            AssertStrongTag(recipe.Version);
        }
    }

    /// <summary>A strong HTTP entity tag as it stands: quoted, not weak.</summary>
    private static void AssertStrongTag(string version)
    {
        Assert.StartsWith("\"", version, StringComparison.Ordinal);
        Assert.EndsWith("\"", version, StringComparison.Ordinal);
    }
}
