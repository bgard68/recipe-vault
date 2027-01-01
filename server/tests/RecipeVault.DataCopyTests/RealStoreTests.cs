using System.Text.Json.Nodes;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;
using RecipeVault.DataCopy;
using RecipeVault.DataCopy.Commands;
using RecipeVault.DataCopy.CosmosDb;
using RecipeVault.Domain.Kitchen;
using Xunit;
using static RecipeVault.DataCopyTests.MadeUpData;

namespace RecipeVault.DataCopyTests;

/// <summary>
/// What the tool wrote, read and changed by the app's own PostgreSQL stores; and what those wrote, taken to
/// Cosmos DB's form. So a mistake the tool makes in writing and in comparing alike is found here.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class RealStoreTests
{
    private static readonly CancellationToken None = CancellationToken.None;

    [Fact]
    public async Task The_stores_read_every_kind_as_it_was()
    {
        await using var rig = await CopiedAsync();
        var database = rig.Postgres;

        var recipe = await database.Store<IRecipeRepository>().GetForUpdateAsync(Ann, Pancakes, None);
        Assert.Equal("Ann's secret pancakes", recipe!.Recipe.Title);
        Assert.Contains("A\0B, Crème brûlée \U0001F370", recipe.Recipe.Description, StringComparison.Ordinal);
        Assert.Equal((string?)rig.Cosmos.Find(Ann, Pancakes)!["_etag"], recipe.Version);
        Assert.Equal(45, (await database.Store<IRecipeRepository>().ListVersionedByUserAsync(Bob, None)).Count);

        var photo = await database.Store<IRecipePhotoStore>().GetAsync(Ann, Pancakes, None);
        Assert.Equal(Bytes(40_000, 1), photo!.Jpeg.ToArray());

        var documents = database.Store<IUserDocumentStore>();
        Assert.Equal(Pancakes, Assert.Single((await documents.GetAsync<MealPlan>(Ann, "meal-plan", None))!.Document.Entries).RecipeId);
        Assert.Equal("2.50", Assert.Single((await documents.GetAsync<ShoppingList>(Ann, "shopping-list", None))!.Document.Items).Amount);

        var key = await database.Store<IIdempotencyStore>().GetAsync(Ann, "idem-" + Hash("1"), None);
        Assert.Equal([Pancakes], key!.Record.RecipeIds);

        var links = await database.Store<IBuiltInLinkStore>().GetAsync(None);
        Assert.Equal(Pancakes, links!.Value.Links["seed-chili"].RecipeId);

        // The samples are not added a second time, which the marker is for.
        Assert.False(await database.Store<IRecipeRepository>().SeedSamplesOnceAsync(Ann, [], None));
    }

    [Fact]
    public async Task A_recipe_deleted_before_the_copy_is_listed_and_can_be_put_back_with_its_picture()
    {
        await using var rig = await CopiedAsync();
        var deleted = rig.Postgres.Store<IDeletedRecipeStore>();

        var entry = Assert.Single(await deleted.ListAsync(Ann, None));
        Assert.Equal("Ann's thrown away soup", entry.Title);
        var found = await deleted.FindAsync(Ann, DeletedId, None);
        var outcome = await deleted.TryRestoreAsync(Ann, DeletedId, found!, "recipe-gone", None);

        Assert.Equal(RestoreStatus.Restored, outcome.Status);
        Assert.Equal(Bytes(5_000, 2), (await rig.Postgres.Store<IRecipePhotoStore>().GetAsync(Ann, "recipe-gone", None))!.Jpeg.ToArray());
        Assert.Equal(Pancakes, (await deleted.FindAsync(Ann, RestoredId, None))!.RestoredAs!.RecipeId);
    }

    [Fact]
    public async Task A_pending_link_ends_when_it_did_has_no_ttl_in_PostgreSQL_and_can_be_finished_there()
    {
        await using var rig = await CopiedAsync();
        var shares = rig.Postgres.Store<IRecipeShareStore>();
        var pending = new ShareLookup(PendingLink, Ann, Pancakes);

        Assert.Equal(pending, await shares.GetLookupAsync(PendingLink, None));
        Assert.Equal(new ShareLookup(Link, Ann, Pancakes), await shares.GetLookupAsync(Link, None));
        Assert.Equal(Link, (await shares.GetAsync(Ann, Pancakes, None))!.Share.TokenHash);
        Assert.Null(JsonNode.Parse(await rig.Postgres.BodyAsync("share:" + PendingLink, "share-lookup"))!["ttl"]);

        Assert.True(await shares.ConfirmLookupAsync(pending, None));
        rig.Clock.Advance(TimeSpan.FromHours(2));
        Assert.Equal(pending, await shares.GetLookupAsync(PendingLink, None));
    }

    [Fact]
    public async Task A_pending_link_that_is_not_finished_is_gone_an_hour_after_it_was_made()
    {
        await using var rig = await CopiedAsync();

        // It was 20 minutes old.
        rig.Clock.Advance(TimeSpan.FromMinutes(41));

        Assert.Null(await rig.Postgres.Store<IRecipeShareStore>().GetLookupAsync(PendingLink, None));
    }

    [Fact]
    public async Task Links_the_store_made_have_the_ttl_in_Cosmos_DB_only_while_they_are_pending()
    {
        await using var rig = await Rig.CreateAsync();
        var shares = rig.Postgres.Store<IRecipeShareStore>();
        var finished = new ShareLookup(Link, Ann, Pancakes);
        await shares.AddPendingLookupAsync(new ShareLookup(PendingLink, Ann, Pancakes), None);
        await shares.AddPendingLookupAsync(finished, None);
        Assert.True(await shares.ConfirmLookupAsync(finished, None));
        rig.Clock.Advance(TimeSpan.FromMinutes(15));

        await CopyBackAsync(rig);

        var pending = rig.Cosmos.Find("share:" + PendingLink, "share-lookup")!;
        Assert.InRange((int)pending["ttl"]!, 2600, 2700);
        AssertSame(ShareLookup(PendingLink, Ann, Pancakes, ttl: (int)pending["ttl"]!), pending);
        AssertSame(ShareLookup(Link, Ann, Pancakes, ttl: null), rig.Cosmos.Find("share:" + Link, "share-lookup")!);
    }

    [Fact]
    public async Task A_public_photo_is_read_by_the_store_and_its_bytes_are_in_the_column()
    {
        await using var rig = await CopiedAsync();
        var publications = rig.Postgres.Store<IPublicationStore>();

        var publication = Assert.Single(await publications.ListAsync(None));
        var photo = await publications.GetPhotoAsync(Ann, Pancakes, None);

        Assert.Equal(publication.Publication.Content.Photo, photo!.Hash);
        Assert.Equal(Bytes(3_000, 3), photo.Jpeg.ToArray());
        Assert.Null(JsonNode.Parse(await rig.Postgres.BodyAsync(Publication.Partition, PublicationId + "-photo"))!["data"]);
        Assert.True(await publications.TryDeleteAsync(publication, None));
        Assert.Null(await publications.GetPhotoAsync(Ann, Pancakes, None));
    }

    [Fact]
    public async Task A_public_photo_the_store_saved_is_in_the_document_in_Cosmos_DB()
    {
        await using var copied = await CopiedAsync();
        var publication = Assert.Single(await copied.Postgres.Store<IPublicationStore>().ListAsync(None)).Publication;
        await using var rig = await Rig.CreateAsync();
        var jpeg = Bytes(4_000, 9);
        var publications = rig.Postgres.Store<IPublicationStore>();
        Assert.True(await publications.TrySaveAsync(
            publication with { Content = publication.Content with { Photo = ShortHash(jpeg) } }, null, new PublicPhoto(ShortHash(jpeg), jpeg), None));

        await CopyBackAsync(rig);

        AssertSame(MadeUpData.PublicPhoto(PublicationId, jpeg), rig.Cosmos.Find(Publication.Partition, PublicationId + "-photo")!);
        AssertSame(PublicationOf(Ann, Pancakes, jpeg), rig.Cosmos.Find(Publication.Partition, PublicationId)!);
    }

    [Fact]
    public async Task What_the_stores_wrote_goes_to_Cosmos_DB_and_back_unchanged()
    {
        await using var copied = await CopiedAsync();
        var recipe = (await copied.Postgres.Store<IRecipeRepository>().GetForUpdateAsync(Ann, Pancakes, None))!.Recipe;
        await using var rig = await Rig.CreateAsync();
        var recipes = rig.Postgres.Store<IRecipeRepository>();
        await recipes.UpsertAsync(recipe, None);
        await recipes.UpsertAsync(recipe with { Id = "recipe-2" }, None);
        Assert.Equal(MoveStatus.Moved, (await rig.Postgres.Store<IDeletedRecipeStore>().MoveAsync(Ann, "recipe-2", null, rig.Clock.GetUtcNow(), None)).Status);
        var now = rig.Clock.GetUtcNow();
        await rig.Postgres.Store<IIdempotencyStore>().TryCreateAsync(
            new IdempotencyRecord("idem-" + Hash("2"), Ann, "create", "hash", IdempotencyRecord.Pending, now, now), None);

        await CopyBackAsync(rig);
        var again = await rig.AnotherPostgresAsync();
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, rig.CosmosDocuments, again.Documents));

        // Byte for byte what the stores wrote, except that the ttl of a key record moves to its end.
        const string Texts = "SELECT string_agg(partition || id || doc_type || sort_key || body, chr(10) ORDER BY partition, id) FROM recipevault.documents WHERE doc_type <> 'idempotency'";
        Assert.Equal(await rig.Postgres.ValueAsync<string>(Texts), await again.ValueAsync<string>(Texts));
        var record = "idem-" + Hash("2");
        AssertSame(
            JsonNode.Parse(await rig.Postgres.BodyAsync(Ann, record))!.AsObject(), JsonNode.Parse(await again.BodyAsync(Ann, record))!.AsObject());
        Assert.Equal(recipe.Title, Assert.Single(await again.Store<IDeletedRecipeStore>().ListAsync(Ann, None)).Title);
    }

    private static async Task<Rig> CopiedAsync()
    {
        var rig = await Rig.CreateAsync(filled: true);
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy));
        return rig;
    }

    /// <summary>Into the rig's own imitated Cosmos DB, which is empty until then.</summary>
    private static async Task CopyBackAsync(Rig rig)
    {
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, rig.CosmosDocuments));
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare, rig.Postgres.Documents, rig.CosmosDocuments));
    }

    /// <summary>The whole document, field by field, apart from what Cosmos DB adds.</summary>
    private static void AssertSame(JsonObject expected, JsonObject actual)
    {
        foreach (var name in new[] { "_rid", "_self", "_etag", "_attachments", "_ts" })
        {
            actual.Remove(name);
        }

        Assert.True(JsonNode.DeepEquals(expected, actual), $"Expected {expected.ToJsonString()} but got {actual.ToJsonString()}");
    }
}
