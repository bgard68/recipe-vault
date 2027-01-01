using System.Text.Json.Nodes;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.StoredForm;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// The shares in PostgreSQL: <see cref="RecipeShareStoreContract"/>, the two documents as stored, a pending
/// lookup's end, two users, and two connections at the critical point.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresRecipeShareStoreTests(PostgresFixture fixture) : RecipeShareStoreContract
{
    private readonly PostgresRecipeRepository _recipes = new(fixture.Database, TimeProvider.System);

    protected override IRecipeShareStore Shares { get; } = new PostgresRecipeShareStore(fixture.Database, TimeProvider.System);

    private RecipeSharingService Sharing => new(_recipes, Shares);

    private SharedRecipeReader Reader => new(_recipes, Shares);

    private static string PartitionOf(string token) => "share:" + ShareToken.Hash(token);

    private async Task<(string UserId, string Token)> ShareOneAsync(string label)
    {
        var userId = TestRecipes.NewUserId(label);
        await _recipes.UpsertAsync(TestRecipes.Make(userId, "r-1"), None);
        var result = await Sharing.TurnOnAsync(userId, "r-1", None);
        Assert.Equal(ShareLinkStatus.Created, result.Status);
        return (userId, result.Token!);
    }

    private async Task<(RecipeShare Share, string Id, string Version)> SaveRecordAsync(string label)
    {
        var share = new RecipeShare(NewUser(label), "r-1", NewHash(), "2026-01-02T03:04:05.000Z");
        Assert.True(await Shares.TrySaveAsync(share, null, None));
        return (share, ShareIds.RecordId("r-1"), (await Shares.GetAsync(share.UserId, "r-1", None))!.Version);
    }

    [Fact]
    public async Task The_stored_documents_are_those_of_Cosmos_DB_and_never_hold_the_token()
    {
        var (userId, token) = await ShareOneAsync("share-docs");
        var share = (await Shares.GetAsync(userId, "r-1", None))!.Share;

        var record = await fixture.StoredAsync(userId, ShareIds.RecordId("r-1"));
        var lookup = await fixture.StoredAsync(PartitionOf(token), ShareIds.LookupId);

        Assert.Equal(ShareToken.Hash(token), share.TokenHash);
        Assert.Equal(CosmosDocuments.ShareRecord(share).ToJsonString(), record.ToJsonString());
        Assert.Equal(CosmosDocuments.ShareLookup(share).ToJsonString(), lookup.ToJsonString());
        Assert.DoesNotContain(token, await fixture.EverythingOfAsync(userId) + await fixture.EverythingOfAsync(PartitionOf(token)), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_pending_lookup_is_gone_after_an_hour_and_a_confirmed_one_stays()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.UtcNow);
        var shares = new PostgresRecipeShareStore(new PostgresDatabase(fixture.Source, clock), clock);
        var pending = new ShareLookup(NewHash(), NewUser("pending"), "r-1");
        var confirmed = new ShareLookup(NewHash(), NewUser("confirmed"), "r-1");
        await shares.AddPendingLookupAsync(pending, None);
        await shares.AddPendingLookupAsync(confirmed, None);
        Assert.True(await shares.ConfirmLookupAsync(confirmed, None));

        clock.Advance(IRecipeShareStore.PendingLifetime - TimeSpan.FromSeconds(1));
        Assert.Equal(pending, await shares.GetLookupAsync(pending.TokenHash, None));
        clock.Advance(TimeSpan.FromSeconds(1));

        Assert.Null(await shares.GetLookupAsync(pending.TokenHash, None));
        Assert.False(await shares.ConfirmLookupAsync(pending, None));
        Assert.Equal(confirmed, await shares.GetLookupAsync(confirmed.TokenHash, None));

        // One that has ended and is not purged yet does not stand in the way.
        await shares.AddPendingLookupAsync(pending, None);
        Assert.Equal(pending, await shares.GetLookupAsync(pending.TokenHash, None));
    }

    /// <summary>The app only asks for hashes it made. Whatever it is asked, it says "no such link".</summary>
    [Theory]
    [InlineData("")]
    [InlineData("a\0b")]
    [InlineData("\ud800")]
    [InlineData("x'; DELETE FROM recipevault.documents; --")]
    public async Task Any_text_is_a_safe_hash(string hash)
    {
        Assert.Null(await Shares.GetLookupAsync(hash, None));
        await Shares.DeleteLookupAsync(hash, None);
    }

    /// <summary>As <see cref="StoredShapeContract"/> asks of every store.</summary>
    [Theory]
    [InlineData("tokenHash", "")]
    [InlineData("recipeCreatedAt", "")]
    [InlineData("", "recipeId")]
    [InlineData("", "owner")]
    public async Task A_share_without_a_field_opens_nothing_and_can_be_turned_off(string withoutInRecord, string withoutInLookup)
    {
        var userId = NewUser("old-share");
        var recipe = TestRecipes.Make(userId, "r-1");
        await _recipes.UpsertAsync(recipe, None);
        var token = ShareToken.New();
        var share = new RecipeShare(userId, "r-1", ShareToken.Hash(token), recipe.CreatedAt);
        await fixture.PutAsync(userId, ShareIds.RecordId("r-1"), "share", CosmosDocuments.ShareRecord(share, withoutInRecord));
        await fixture.PutAsync(PartitionOf(token), ShareIds.LookupId, "share-lookup", CosmosDocuments.ShareLookup(share, withoutInLookup));

        Assert.Null(await Reader.ReadAsync(token, None));

        await Sharing.TurnOffAsync(userId, "r-1", None);
        Assert.False(await Sharing.IsSharedAsync(userId, "r-1", None));
    }

    [Fact]
    public async Task A_record_that_names_no_recipe_is_not_listed()
    {
        var userId = NewUser("nameless");
        await fixture.PutAsync(userId, "share-x", "share", new JsonObject { ["id"] = "share-x", ["userId"] = userId, ["docType"] = "share" });

        Assert.Empty(await Shares.ListRecipeIdsAsync(userId, None));
    }

    [Fact]
    public async Task No_method_reaches_another_users_documents()
    {
        var (victim, token) = await ShareOneAsync("victim");
        var record = (await Shares.GetAsync(victim, "r-1", None))!;
        var me = NewUser("me");
        var mine = new ShareLookup(NewHash(), me, "r-1");

        await PostgresSharedStoreSteps.AssertEveryMethodLeavesAsync<IRecipeShareStore>(
            async () => await fixture.EverythingOfAsync(victim) + await fixture.EverythingOfAsync(PartitionOf(token)),
            (nameof(IRecipeShareStore.GetAsync), async () => Assert.Null(await Shares.GetAsync(me, "r-1", None))),
            (nameof(IRecipeShareStore.ListRecipeIdsAsync), async () => Assert.Empty(await Shares.ListRecipeIdsAsync(me, None))),
            (nameof(IRecipeShareStore.TrySaveAsync), async () => Assert.False(
                await Shares.TrySaveAsync(record.Share with { UserId = me }, record.Version, None))),
            (nameof(IRecipeShareStore.TryDeleteAsync), async () => Assert.True(await Shares.TryDeleteAsync(me, "r-1", record.Version, None))),
            (nameof(IRecipeShareStore.TrySaveAsync), async () => Assert.True(
                await Shares.TrySaveAsync(record.Share with { UserId = me }, null, None))),
            (nameof(IRecipeShareStore.AddPendingLookupAsync), () => Shares.AddPendingLookupAsync(mine, None)),

            // Somebody else's link: the lookup that is there stays whose it is.
            (nameof(IRecipeShareStore.AddPendingLookupAsync), () => Shares.AddPendingLookupAsync(mine with { TokenHash = ShareToken.Hash(token) }, None)),
            (nameof(IRecipeShareStore.ConfirmLookupAsync), async () => Assert.True(await Shares.ConfirmLookupAsync(mine, None))),
            (nameof(IRecipeShareStore.GetLookupAsync), async () => Assert.Equal(mine, await Shares.GetLookupAsync(mine.TokenHash, None))),
            (nameof(IRecipeShareStore.DeleteLookupAsync), () => Shares.DeleteLookupAsync(mine.TokenHash, None)));

        Assert.NotNull(await Reader.ReadAsync(token, None));
    }

    /// <summary>Even a user whose id were the lookup's partition could not list, read or delete it.</summary>
    [Fact]
    public async Task Share_documents_are_not_recipes_in_either_partition()
    {
        var (userId, token) = await ShareOneAsync("share-hidden");
        var partition = PartitionOf(token);

        Assert.Equal(["r-1"], (await _recipes.ListVersionedByUserAsync(userId, None)).Select(r => r.Recipe.Id));
        Assert.Empty(await _recipes.ListVersionedByUserAsync(partition, None));
        Assert.Null(await _recipes.GetForUpdateAsync(partition, ShareIds.LookupId, None));
        Assert.False(await _recipes.DeleteAsync(partition, ShareIds.LookupId, None));
        Assert.Equal(0, await new PostgresRecipeEraser(fixture.Database).DeleteAllRecipesAsync(partition, None));
        Assert.NotNull(await Reader.ReadAsync(token, None));
    }
}
