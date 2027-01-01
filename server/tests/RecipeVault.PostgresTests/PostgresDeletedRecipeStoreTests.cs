using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>PostgreSQL against <see cref="DeletedRecipeStoreContract"/>, the same assertions every other store passes.</summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresDeletedRecipeStoreContractTests(PostgresFixture fixture) : DeletedRecipeStoreContract
{
    private readonly PostgresDeletedRecipeSteps _steps = new(fixture);

    protected override IDeletedRecipeStore Deleted => _steps.Deleted;

    protected override IRecipeRepository Recipes => _steps.Recipes;

    protected override IRecipePhotoStore Photos => _steps.Photos;
}

/// <summary>
/// The stores over one clock, which stands at the time the contract deletes at: what is kept expires 30 days
/// after that, and with the computer's clock these tests would fail from 2027-01-30 on.
/// </summary>
internal sealed class PostgresDeletedRecipeSteps
{
    public const string Id = "r-1";

    private static readonly CancellationToken None = CancellationToken.None;

    public PostgresDeletedRecipeSteps(PostgresFixture fixture)
    {
        Database = new PostgresDatabase(fixture.Source, Clock);
        Recipes = new PostgresRecipeRepository(Database, Clock);
        Photos = new PostgresRecipePhotoStore(Database);
        Deleted = new PostgresDeletedRecipeStore(Database, Clock);
    }

    public FakeTimeProvider Clock { get; } = new(new DateTimeOffset(2026, 12, 31, 10, 0, 0, TimeSpan.Zero));

    public PostgresDatabase Database { get; }

    public PostgresRecipeRepository Recipes { get; }

    public PostgresRecipePhotoStore Photos { get; }

    public PostgresDeletedRecipeStore Deleted { get; }

    public static string PhotoIdOf(string recipeId) => "photo-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(recipeId)));

    public async Task<VersionedRecipe> AddAsync(string userId, string id = Id, JpegPhoto? photo = null)
    {
        var saved = await Recipes.UpsertAsync(TestRecipes.Make(userId, id), None);
        if (photo is null)
        {
            return saved;
        }

        var outcome = await Photos.TrySaveAsync(saved.Recipe with { Photo = photo.Hash }, saved.Version, photo, None);
        Assert.Equal(ReplaceStatus.Replaced, outcome.Status);
        return new VersionedRecipe(outcome.Recipe!, outcome.Version!);
    }

    public Task<MoveOutcome> TryMoveAsync(string userId, string id = Id, string? version = null) =>
        Deleted.MoveAsync(userId, id, version, Clock.GetUtcNow(), None);

    public async Task<string> MoveAsync(string userId, string id = Id)
    {
        var outcome = await TryMoveAsync(userId, id);
        Assert.Equal(MoveStatus.Moved, outcome.Status);
        return outcome.DeletedId!;
    }

    public async Task<DeletedRecipeFound> FindAsync(string userId, string deletedId)
    {
        var found = await Deleted.FindAsync(userId, deletedId, None);
        Assert.NotNull(found);
        return found;
    }

    public async Task<RestoreOutcome> RestoreAsync(string userId, string deletedId, string asId = Id) =>
        await Deleted.TryRestoreAsync(userId, deletedId, await FindAsync(userId, deletedId), asId, None);

    /// <summary>All four kinds for a new user, who also has a recipe and its picture.</summary>
    public async Task<(string UserId, string Marker, string Kept)> WithAllFourKindsAsync(string label)
    {
        var user = TestRecipes.NewUserId(label);
        await AddAsync(user, "r-restored", TestJpeg.Photo(1));
        var marker = await MoveAsync(user, "r-restored");
        Assert.Equal(RestoreStatus.Restored, (await RestoreAsync(user, marker, "r-restored")).Status);
        await AddAsync(user, "r-kept", TestJpeg.Photo(2));
        return (user, marker, await MoveAsync(user, "r-kept"));
    }
}

/// <summary>Deleted recipes as they are stored, when they expire, what is left of a part, and whose they are.</summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresDeletedRecipeStoreTests(PostgresFixture fixture)
{
    private const string Id = PostgresDeletedRecipeSteps.Id;

    private static readonly CancellationToken None = CancellationToken.None;

    private readonly PostgresDeletedRecipeSteps _steps = new(fixture);

    private PostgresDeletedRecipeStore Deleted => _steps.Deleted;

    private static void AssertJson(JsonObject expected, JsonObject actual) =>
        Assert.True(JsonNode.DeepEquals(expected, actual), $"Expected {expected.ToJsonString()}\nbut found {actual.ToJsonString()}");

    private async Task<string[]> IdsAsync(string userId) =>
        await fixture.AdminValueAsync<string[]>(
            "SELECT coalesce(array_agg(id::text ORDER BY id), '{}') FROM recipevault.documents WHERE partition = $1", userId);

    private Task<DateTime> ExpiryAsync(string userId, string id) =>
        fixture.AdminValueAsync<DateTime>("SELECT expires_at FROM recipevault.documents WHERE partition = $1 AND id = $2", userId, id);

    private Task DeleteRowAsync(string userId, string id) =>
        fixture.AdminAsync("DELETE FROM recipevault.documents WHERE partition = $1 AND id = $2", userId, id);

    [Fact]
    public async Task A_deleted_recipe_is_three_documents_in_the_known_form_that_expire_after_30_days()
    {
        var user = TestRecipes.NewUserId("deleted-docs");
        var photo = TestJpeg.Parse(TestJpeg.Canvas);
        var saved = await _steps.AddAsync(user, photo: photo);
        var before = await fixture.StoredAsync(user, Id);

        var id = await _steps.MoveAsync(user);

        Assert.Equal("deleted-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(Id + "\n" + saved.Version))), id);
        Assert.Equal([id, id + "-body", id + "-photo"], await IdsAsync(user));
        var body = await fixture.AdminValueAsync<int>(
            "SELECT octet_length(body) FROM recipevault.documents WHERE partition = $1 AND id = $2", user, id + "-body");
        AssertJson(
            new JsonObject
            {
                ["id"] = id,
                ["userId"] = user,
                ["docType"] = "deleted-recipe",
                ["recipeId"] = Id,
                ["title"] = "Toast",
                ["deletedAt"] = "2026-12-31T10:00:00.000Z",
                ["bytes"] = body + photo.Bytes.Length,
                ["photoHash"] = photo.Hash,
                ["ttl"] = 2_592_000,
            },
            await fixture.StoredAsync(user, id));
        AssertJson(
            new JsonObject { ["id"] = id + "-body", ["userId"] = user, ["docType"] = "deleted-body", ["recipe"] = before, ["ttl"] = 2_592_000 },
            await fixture.StoredAsync(user, id + "-body"));
        AssertJson(
            new JsonObject { ["id"] = id + "-photo", ["userId"] = user, ["docType"] = "deleted-photo", ["hash"] = photo.Hash, ["ttl"] = 2_592_000 },
            await fixture.StoredAsync(user, id + "-photo"));
        Assert.Equal(
            photo.Bytes.ToArray(),
            await fixture.AdminValueAsync<byte[]>("SELECT data FROM recipevault.documents WHERE partition = $1 AND id = $2", user, id + "-photo"));
        foreach (var part in new[] { id, id + "-body", id + "-photo" })
        {
            Assert.Equal(new DateTime(2027, 1, 30, 10, 0, 0, DateTimeKind.Utc), await ExpiryAsync(user, part));
            Assert.Equal(
                (string)(await fixture.StoredAsync(user, part))["docType"]!,
                await fixture.AdminValueAsync<string>("SELECT doc_type::text FROM recipevault.documents WHERE partition = $1 AND id = $2", user, part));
        }
    }

    [Fact]
    public async Task Without_a_photo_the_header_names_none_and_there_is_no_copy()
    {
        var user = TestRecipes.NewUserId("deleted-no-photo");
        await _steps.AddAsync(user);

        var id = await _steps.MoveAsync(user);

        Assert.Equal([id, id + "-body"], await IdsAsync(user));
        Assert.False((await fixture.StoredAsync(user, id)).ContainsKey("photoHash"));
    }

    [Theory]
    [InlineData(Id)]
    [InlineData("r-new")]
    public async Task A_restore_puts_every_field_back_and_leaves_a_marker_for_a_day(string asId)
    {
        var user = TestRecipes.NewUserId("deleted-fields");
        await _steps.AddAsync(user, photo: TestJpeg.Photo());
        var before = await fixture.StoredAsync(user, Id);
        before["title"] = "Nul \0, 料理 🍞";
        before["fromNewerVersion"] = new JsonObject { ["kept"] = 1.50m, ["nothing"] = null, ["text"] = "é <b>" };
        before["ingredients"]![0]!["fromNewerVersion"] = "in a row";
        await fixture.PutAsync(user, Id, "recipe", before);

        var id = await _steps.MoveAsync(user);
        _steps.Clock.Advance(TimeSpan.FromDays(2));
        var outcome = await _steps.RestoreAsync(user, id, asId);

        Assert.Equal(RestoreStatus.Restored, outcome.Status);
        Assert.True(outcome.Recipe!.UnknownBytes > 0);
        Assert.Equal(new[] { id, PostgresDeletedRecipeSteps.PhotoIdOf(asId), asId }.Order(StringComparer.Ordinal), await IdsAsync(user));
        before["id"] = asId;
        AssertJson(before, await fixture.StoredAsync(user, asId));
        AssertJson(
            new JsonObject
            {
                ["id"] = id, ["userId"] = user, ["docType"] = "deleted-restored", ["recipeId"] = asId, ["newId"] = asId != Id, ["ttl"] = 86_400,
            },
            await fixture.StoredAsync(user, id));
        Assert.Equal(new DateTime(2027, 1, 3, 10, 0, 0, DateTimeKind.Utc), await ExpiryAsync(user, id));
        Assert.Equal(
            1, await fixture.AdminValueAsync<long>("SELECT count(*) FROM recipevault.documents WHERE partition = $1 AND expires_at IS NOT NULL", user));
        var picture = (await _steps.Photos.GetAsync(user, asId, None))!;
        Assert.Equal((TestJpeg.Photo().Hash, asId), (picture.Hash, Assert.Single(await _steps.Photos.ListAsync(user, None)).RecipeId));
    }

    /// <summary>An untouched recipe comes back as the very text it was, at the place in the list it had.</summary>
    [Fact]
    public async Task A_restore_under_the_old_id_stores_the_same_text_and_sort_key()
    {
        const string stored = "SELECT body || '|' || sort_key || '|' || doc_type FROM recipevault.documents WHERE partition = $1 AND id = $2";
        var user = TestRecipes.NewUserId("deleted-text");
        await _steps.Recipes.UpsertAsync(TestRecipes.Make(user, Id, "Žluté <料理> \0 '); --"), None);
        var before = await fixture.AdminValueAsync<string>(stored, user, Id);

        await _steps.RestoreAsync(user, await _steps.MoveAsync(user));

        Assert.Equal(before, await fixture.AdminValueAsync<string>(stored, user, Id));
    }

    [Fact]
    public async Task No_other_read_finds_any_of_the_four_kinds()
    {
        var (user, marker, kept) = await _steps.WithAllFourKindsAsync("deleted-reads");
        string[] ids = [marker, kept, kept + "-body", kept + "-photo"];

        Assert.Equal(["r-restored"], (await _steps.Recipes.ListVersionedByUserAsync(user, None)).Select(r => r.Recipe.Id));
        Assert.Equal(1, await _steps.Recipes.CountByUserAsync(user, None));
        Assert.Equal(["r-restored"], (await _steps.Recipes.GetManyAsync(user, [.. ids, "r-restored"], None)).Select(r => r.Recipe.Id));
        Assert.False(await _steps.Recipes.HoldsMoreThanAsync(user, 0, new HashSet<string> { "r-restored" }, None));
        var page = await new PostgresRecipePages(_steps.Database).ReadPageAsync(user, RecipeQuery.None, 50, null, None);
        Assert.Equal(["r-restored"], page!.Recipes.Select(r => r.Recipe.Id));
        Assert.Equal(["r-restored"], (await _steps.Photos.ListAsync(user, None)).Select(p => p.RecipeId));
        Assert.Equal(1, await _steps.Photos.CountAsync(user, None));
    }

    [Fact]
    public async Task No_other_write_touches_any_of_the_four_kinds()
    {
        const string rows = "SELECT string_agg(d::text, chr(10) ORDER BY id) FROM recipevault.documents d WHERE partition = $1 AND id LIKE 'deleted-%'";
        var (user, marker, kept) = await _steps.WithAllFourKindsAsync("deleted-writes");
        var before = await fixture.AdminValueAsync<string>(rows, user);
        foreach (var id in new[] { marker, kept, kept + "-body", kept + "-photo" })
        {
            Assert.Null(await _steps.Recipes.GetForUpdateAsync(user, id, None));
            Assert.False(await _steps.Recipes.DeleteAsync(user, id, None));
            Assert.Equal(ReplaceStatus.NotFound, (await _steps.Recipes.ReplaceAsync(TestRecipes.Make(user, id), "\"v\"", None)).Status);
            await Assert.ThrowsAsync<ArgumentException>(() => _steps.Recipes.UpsertAsync(TestRecipes.Make(user, id), None));
            Assert.Equal(new MoveOutcome(MoveStatus.NotFound), await _steps.TryMoveAsync(user, id));
            var found = await _steps.FindAsync(user, kept);
            await Assert.ThrowsAsync<ArgumentException>(() => Deleted.TryRestoreAsync(user, kept, found, id, None));
        }

        Assert.Equal(0, await new PostgresIdempotencyStore(_steps.Database).DeleteAllRecordsAsync(user, None));
        Assert.Equal(1, await new PostgresRecipeEraser(_steps.Database).DeleteAllRecipesAsync(user, None));
        await _steps.Recipes.SeedSamplesOnceAsync(user, [TestRecipes.Make(user, "seed-1")], None);

        Assert.Equal(before, await fixture.AdminValueAsync<string>(rows, user));
    }

    [Fact]
    public async Task Removing_all_leaves_the_users_other_documents()
    {
        var (user, _, _) = await _steps.WithAllFourKindsAsync("deleted-remove-all");
        await _steps.Recipes.SeedSamplesOnceAsync(user, [], None);
        var others = (await IdsAsync(user)).Where(id => !id.StartsWith("deleted-", StringComparison.Ordinal)).ToArray();

        await Deleted.RemoveAllAsync(user, None);

        Assert.Equal(3, others.Length);
        Assert.Equal(others, await IdsAsync(user));
    }

    /// <summary>What a purge that stopped between two lots leaves, an expired one, and an id of no known form.</summary>
    [Fact]
    public async Task Removing_all_takes_contents_without_a_header_and_expired_ones_too()
    {
        var user = TestRecipes.NewUserId("deleted-orphans");
        for (var i = 0; i < 3; i++)
        {
            await _steps.AddAsync(user, photo: TestJpeg.Photo());
            var id = await _steps.MoveAsync(user);
            await DeleteRowAsync(user, i == 0 ? id : id + "-body");
            if (i == 2)
            {
                await DeleteRowAsync(user, id);
            }
        }

        await fixture.PutAsync(user, "deleted-odd", "deleted-recipe", new JsonObject { ["bytes"] = "12" });
        _steps.Clock.Advance(TimeSpan.FromDays(31));
        Assert.Equal(6, await fixture.RowsOfAsync(user));

        await Deleted.RemoveAllAsync(user, None);

        Assert.Empty(await IdsAsync(user));
    }

    [Theory]
    [InlineData("")]
    [InlineData("-body")]
    [InlineData("-photo")]
    public async Task Removing_one_takes_what_is_left_of_it(string gone)
    {
        var user = TestRecipes.NewUserId("deleted-part");
        await _steps.AddAsync(user, photo: TestJpeg.Photo());
        var id = await _steps.MoveAsync(user);
        await DeleteRowAsync(user, id + gone);

        await Deleted.RemoveAsync(user, id, None);

        Assert.Empty(await IdsAsync(user));
    }

    [Fact]
    public async Task A_header_whose_content_is_gone_is_not_found()
    {
        var user = TestRecipes.NewUserId("deleted-no-body");
        await _steps.AddAsync(user);
        var id = await _steps.MoveAsync(user);
        var found = await _steps.FindAsync(user, id);
        await DeleteRowAsync(user, id + "-body");

        Assert.Null(await Deleted.FindAsync(user, id, None));
        Assert.Equal(new RestoreOutcome(RestoreStatus.Changed), await Deleted.TryRestoreAsync(user, id, found, Id, None));
        Assert.Equal([id], await IdsAsync(user));
    }

    [Theory]
    [InlineData("-body")]
    [InlineData("-photo")]
    [InlineData("/../r-1")]
    [InlineData("\0")]
    public async Task An_id_of_another_form_finds_and_removes_nothing(string suffix)
    {
        var user = TestRecipes.NewUserId("deleted-form");
        await _steps.AddAsync(user, photo: TestJpeg.Photo());
        var id = await _steps.MoveAsync(user);
        var found = await _steps.FindAsync(user, id);

        Assert.Null(await Deleted.FindAsync(user, id + suffix, None));
        Assert.Null(await Deleted.FindAsync(user, id.ToUpperInvariant(), None));
        Assert.Equal(RestoreStatus.Changed, (await Deleted.TryRestoreAsync(user, id + suffix, found, Id, None)).Status);
        await Deleted.RemoveAsync(user, id + suffix, None);

        Assert.Equal(3, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task A_recipe_that_lost_its_picture_is_moved_and_restored_without_one()
    {
        var user = TestRecipes.NewUserId("deleted-lost-photo");
        await _steps.AddAsync(user, photo: TestJpeg.Photo());
        await DeleteRowAsync(user, PostgresDeletedRecipeSteps.PhotoIdOf(Id));

        var id = await _steps.MoveAsync(user);

        Assert.False((await _steps.FindAsync(user, id)).Content!.HasPhoto);
        Assert.Equal(RestoreStatus.Restored, (await _steps.RestoreAsync(user, id)).Status);
    }

    /// <summary>A picture left behind by a recipe that is gone is not overwritten, and the refused restore stored nothing.</summary>
    [Fact]
    public async Task A_picture_left_under_the_old_id_sends_the_restore_to_another_one()
    {
        var user = TestRecipes.NewUserId("deleted-old-photo");
        await _steps.AddAsync(user, photo: TestJpeg.Photo(1));
        var id = await _steps.MoveAsync(user);
        await _steps.AddAsync(user, photo: TestJpeg.Photo(2));
        await DeleteRowAsync(user, Id);
        var before = await fixture.EverythingOfAsync(user);

        Assert.Equal(new RestoreOutcome(RestoreStatus.IdTaken), await _steps.RestoreAsync(user, id));
        Assert.Equal(before, await fixture.EverythingOfAsync(user));
        Assert.Equal(RestoreStatus.Restored, (await _steps.RestoreAsync(user, id, "r-2")).Status);

        Assert.Equal(TestJpeg.Photo(1).Hash, (await _steps.Photos.GetAsync(user, "r-2", None))!.Hash);
    }

    /// <summary>Listed and found, as the port says, but nothing brings it back, and it can be removed.</summary>
    [Fact]
    public async Task An_expired_one_is_listed_and_found_and_not_restored_and_goes_with_the_purge()
    {
        var (user, marker, kept) = await _steps.WithAllFourKindsAsync("deleted-expired");
        var purge = new PostgresPurge(fixture.Source, _steps.Clock);
        _steps.Clock.Advance(TimeSpan.FromDays(30) - TimeSpan.FromMilliseconds(1));
        await purge.RunAsync(50, None);
        Assert.Null(await Deleted.FindAsync(user, marker, None));
        Assert.Equal(5, await fixture.RowsOfAsync(user));
        _steps.Clock.Advance(TimeSpan.FromMilliseconds(1));

        Assert.Equal(kept, Assert.Single(await Deleted.ListAsync(user, None)).Id);
        Assert.Equal(new RestoreOutcome(RestoreStatus.Changed), await _steps.RestoreAsync(user, kept, "r-kept"));
        Assert.Equal(5, await fixture.RowsOfAsync(user));

        await purge.RunAsync(50, None);

        Assert.Empty(await Deleted.ListAsync(user, None));
        Assert.Equal(2, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task A_marker_that_has_expired_is_still_found_until_it_is_purged_and_is_not_removed()
    {
        var (user, marker, _) = await _steps.WithAllFourKindsAsync("deleted-old-marker");
        _steps.Clock.Advance(TimeSpan.FromHours(25));

        await Deleted.RemoveAsync(user, marker, None);

        Assert.Equal(new RestoredRecipe("r-restored", false), (await _steps.FindAsync(user, marker)).RestoredAs);
    }

    [Fact]
    public async Task No_method_reaches_another_users_documents()
    {
        var (victim, marker, kept) = await _steps.WithAllFourKindsAsync("victim");
        var version = (await _steps.Recipes.GetForUpdateAsync(victim, "r-restored", None))!.Version;
        var found = await _steps.FindAsync(victim, kept);
        var me = TestRecipes.NewUserId("me");

        await PostgresSharedStoreSteps.AssertEveryMethodLeavesAsync<IDeletedRecipeStore>(
            () => fixture.EverythingOfAsync(victim),
            (nameof(IDeletedRecipeStore.MoveAsync), async () =>
            {
                Assert.Equal(new MoveOutcome(MoveStatus.NotFound), await _steps.TryMoveAsync(me, "r-restored"));
                Assert.Equal(new MoveOutcome(MoveStatus.NotFound), await _steps.TryMoveAsync(me, "r-restored", version));
            }),
            (nameof(IDeletedRecipeStore.ListAsync), async () => Assert.Empty(await Deleted.ListAsync(me, None))),
            (nameof(IDeletedRecipeStore.FindAsync), async () =>
            {
                Assert.Null(await Deleted.FindAsync(me, kept, None));
                Assert.Null(await Deleted.FindAsync(me, marker, None));
            }),
            (nameof(IDeletedRecipeStore.TryRestoreAsync), async () => Assert.Equal(
                new RestoreOutcome(RestoreStatus.Changed), await Deleted.TryRestoreAsync(me, kept, found, "r-kept", None))),
            (nameof(IDeletedRecipeStore.RemoveAsync), async () =>
            {
                await Deleted.RemoveAsync(me, kept, None);
                await Deleted.RemoveAsync(me, marker, None);
            }),
            (nameof(IDeletedRecipeStore.RemoveAllAsync), () => Deleted.RemoveAllAsync(me, None)));

        Assert.Equal(0, await fixture.RowsOfAsync(me));
    }
}
