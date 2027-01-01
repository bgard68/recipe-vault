using System.Diagnostics;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;
using Xunit.Abstractions;

namespace RecipeVault.CosmosTests;

/// <summary>
/// Deleted recipes against a real Cosmos DB (the emulator): <see cref="DeletedRecipeStoreContract"/>, the
/// documents as stored, that no other operation sees them, lost answers and changes at the same moment,
/// the largest recipe, and what each step costs in request units (written to the test output, as
/// <see cref="CosmosCountChargeTests"/> does; emulator figures, which approximate the service's).
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosDeletedRecipeTests(CosmosEmulatorFixture fixture, ITestOutputHelper output) : DeletedRecipeStoreContract, IDisposable
{
    private const string Id = "r-1";
    private const int KeptTtl = 30 * 24 * 60 * 60;
    private const int MarkerTtl = 24 * 60 * 60;
    private static readonly DateTimeOffset Now = new(2026, 12, 31, 10, 0, 0, TimeSpan.Zero);
    private static readonly string[] SystemProperties = ["_rid", "_self", "_etag", "_attachments", "_ts"];

    private readonly CosmosRecipeRepository _recipes = fixture.Repository();
    private readonly CosmosRecipePhotoStore _photos = new(fixture.Container);
    private readonly CosmosDeletedRecipeStore _deleted = new(fixture.Container);
    private readonly List<CosmosClient> _clients = [];

    protected override IDeletedRecipeStore Deleted => _deleted;

    protected override IRecipeRepository Recipes => _recipes;

    protected override IRecipePhotoStore Photos => _photos;

    public void Dispose() => _clients.ForEach(client => client.Dispose());

    /// <summary>This run's container, with <paramref name="handler"/> first in the request pipeline.</summary>
    private Container Through(RequestHandler handler)
    {
        var (plain, _) = fixture.OwnClient();
        using (plain)
        {
            var options = plain.ClientOptions;
            options.CustomHandlers.Clear();
            options.CustomHandlers.Add(handler);
            options.CustomHandlers.Add(new StripSerializationFormatsHandler());

            // So that an injected 429 is not retried for long; 429 is the only status this is about.
            options.MaxRetryAttemptsOnRateLimitedRequests = 0;
            var client = new CosmosClient(
                plain.Endpoint.AbsoluteUri, Environment.GetEnvironmentVariable(CosmosEmulatorFixture.KeyVariable)!.Trim(), options);
            _clients.Add(client);
            return client.GetContainer(fixture.DatabaseId, CosmosEmulatorFixture.ContainerId);
        }
    }

    private async Task<VersionedRecipe> AddAsync(string userId, string id = Id, JpegPhoto? photo = null, string notes = "")
    {
        var saved = await _recipes.UpsertAsync(TestRecipes.Make(userId, id) with { Notes = notes }, None);
        if (photo is null)
        {
            return saved;
        }

        var outcome = await _photos.TrySaveAsync(saved.Recipe with { Photo = photo.Hash }, saved.Version, photo, None);
        return new VersionedRecipe(outcome.Recipe!, outcome.Version!);
    }

    private static async Task<string> MoveAsync(CosmosDeletedRecipeStore store, string userId, string id = Id)
    {
        var outcome = await store.MoveAsync(userId, id, version: null, Now, None);
        Assert.Equal(MoveStatus.Moved, outcome.Status);
        return outcome.DeletedId!;
    }

    private async Task<RestoreOutcome> RestoreAsync(CosmosDeletedRecipeStore store, string userId, string deletedId, string asId = Id) =>
        await store.TryRestoreAsync(userId, deletedId, (await _deleted.FindAsync(userId, deletedId, None))!, asId, None);

    /// <summary>Every document of the user by id, without what Cosmos DB adds.</summary>
    private async Task<SortedDictionary<string, JsonObject>> DocumentsAsync(string userId)
    {
        using var iterator = fixture.Container.GetItemQueryIterator<JsonElement>(
            new QueryDefinition("SELECT * FROM c"), requestOptions: new QueryRequestOptions { PartitionKey = new PartitionKey(userId) });
        var documents = new SortedDictionary<string, JsonObject>(StringComparer.Ordinal);
        while (iterator.HasMoreResults)
        {
            foreach (var row in await iterator.ReadNextAsync())
            {
                var document = JsonObject.Create(row)!;
                foreach (var name in SystemProperties)
                {
                    document.Remove(name);
                }

                documents.Add((string)document["id"]!, document);
            }
        }

        return documents;
    }

    private async Task WriteAsync(string userId, JsonObject document)
    {
        using var content = new MemoryStream(Encoding.UTF8.GetBytes(document.ToJsonString()));
        using var response = await fixture.Container.UpsertItemStreamAsync(content, new PartitionKey(userId));
        response.EnsureSuccessStatusCode();
    }

    private async Task DeleteDocumentAsync(string userId, string id)
    {
        using var response = await fixture.Container.DeleteItemStreamAsync(id, new PartitionKey(userId));
        response.EnsureSuccessStatusCode();
    }

    private static string PhotoIdOf(string recipeId) =>
        "photo-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(recipeId)));

    /// <summary>A picture of exactly the largest size that is accepted.</summary>
    private static JpegPhoto LargestPhoto()
    {
        var frame = TestJpeg.Make(scanBytes: 0).Length;
        var photo = TestJpeg.Parse(TestJpeg.Make(scanBytes: JpegPhoto.MaxBytes - frame));
        Assert.Equal(JpegPhoto.MaxBytes, photo.Bytes.Length);
        return photo;
    }

    [Fact]
    public async Task A_deleted_recipe_is_three_documents_that_expire_after_30_days()
    {
        var user = TestRecipes.NewUserId("deleted-docs");
        var photo = TestJpeg.Parse(TestJpeg.Canvas);
        var saved = await AddAsync(user, photo: photo);
        var before = (await DocumentsAsync(user))[Id];

        var id = await MoveAsync(_deleted, user);

        Assert.Equal(
            "deleted-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(Id + "\n" + saved.Version))), id);
        var documents = await DocumentsAsync(user);
        Assert.Equal([id, id + "-body", id + "-photo"], documents.Keys);
        var bytes = Assert.Single(await _deleted.ListAsync(user, None)).Bytes;
        AssertJson(
            new JsonObject
            {
                ["id"] = id,
                ["userId"] = user,
                ["docType"] = "deleted-recipe",
                ["recipeId"] = Id,
                ["title"] = "Toast",
                ["deletedAt"] = "2026-12-31T10:00:00.000Z",
                ["bytes"] = bytes,
                ["photoHash"] = photo.Hash,
                ["ttl"] = KeptTtl,
            },
            documents[id]);
        AssertJson(
            new JsonObject { ["id"] = id + "-body", ["userId"] = user, ["docType"] = "deleted-body", ["recipe"] = before, ["ttl"] = KeptTtl },
            documents[id + "-body"]);
        AssertJson(
            new JsonObject
            {
                ["id"] = id + "-photo",
                ["userId"] = user,
                ["docType"] = "deleted-photo",
                ["hash"] = photo.Hash,
                ["data"] = Convert.ToBase64String(photo.Bytes.Span),
                ["ttl"] = KeptTtl,
            },
            documents[id + "-photo"]);
    }

    [Fact]
    public async Task Without_a_photo_the_header_names_none_and_there_is_no_copy()
    {
        var user = TestRecipes.NewUserId("deleted-no-photo");
        await AddAsync(user);

        var id = await MoveAsync(_deleted, user);

        var documents = await DocumentsAsync(user);
        Assert.Equal([id, id + "-body"], documents.Keys);
        Assert.False(documents[id].ContainsKey("photoHash"));
    }

    [Theory]
    [InlineData(Id)]
    [InlineData("r-new")]
    public async Task A_restore_puts_every_field_back_and_leaves_a_marker_for_a_day(string asId)
    {
        var user = TestRecipes.NewUserId("deleted-fields");
        var photo = TestJpeg.Photo();
        await AddAsync(user, photo: photo);
        var before = (await DocumentsAsync(user))[Id];
        before["fromNewerVersion"] = new JsonObject { ["kept"] = 1.50m, ["nothing"] = null, ["text"] = "é <b>" };
        before["ingredients"]![0]!["fromNewerVersion"] = "in a row";
        await WriteAsync(user, before);

        var id = await MoveAsync(_deleted, user);
        var outcome = await RestoreAsync(_deleted, user, id, asId);

        Assert.Equal(RestoreStatus.Restored, outcome.Status);
        Assert.True(outcome.Recipe!.UnknownBytes > 0);
        var documents = await DocumentsAsync(user);
        Assert.Equal(new[] { id, PhotoIdOf(asId), asId }.Order(StringComparer.Ordinal), documents.Keys);
        before["id"] = asId;
        AssertJson(before, documents[asId]);
        AssertJson(
            new JsonObject
            {
                ["id"] = id,
                ["userId"] = user,
                ["docType"] = "deleted-restored",
                ["recipeId"] = asId,
                ["newId"] = asId != Id,
                ["ttl"] = MarkerTtl,
            },
            documents[id]);
        Assert.Equal(asId, (string)documents[PhotoIdOf(asId)]["recipeId"]!);
        Assert.Equal("photo", (string)documents[PhotoIdOf(asId)]["docType"]!);
        Assert.False(documents[PhotoIdOf(asId)].ContainsKey("ttl"));
    }

    private static void AssertJson(JsonObject expected, JsonObject actual) =>
        Assert.True(JsonNode.DeepEquals(expected, actual), $"Expected {expected.ToJsonString()}\nbut found {actual.ToJsonString()}");

    /// <summary>All four kinds in the partition of a user who also has a recipe, a picture and a share-free plan.</summary>
    private async Task<(string UserId, string[] Ids)> WithAllFourKindsAsync(string label)
    {
        var user = TestRecipes.NewUserId(label);
        await AddAsync(user, "r-restored", TestJpeg.Photo(1));
        var marker = await MoveAsync(_deleted, user, "r-restored");
        Assert.Equal(RestoreStatus.Restored, (await RestoreAsync(_deleted, user, marker, "r-restored")).Status);
        await AddAsync(user, "r-kept", TestJpeg.Photo(2));
        var kept = await MoveAsync(_deleted, user, "r-kept");
        string[] ids = [marker, kept, kept + "-body", kept + "-photo"];
        var documents = await DocumentsAsync(user);
        Assert.Equal(
            ["deleted-restored", "deleted-recipe", "deleted-body", "deleted-photo"], ids.Select(id => (string)documents[id]["docType"]!));
        return (user, ids);
    }

    [Fact]
    public async Task No_other_read_finds_any_of_the_four_kinds()
    {
        var (user, ids) = await WithAllFourKindsAsync("deleted-reads");
        var recipe = (await _recipes.GetForUpdateAsync(user, "r-restored", None))!.Recipe;

        Assert.Equal(["r-restored"], (await _recipes.ListVersionedByUserAsync(user, None)).Select(r => r.Recipe.Id));
        Assert.Equal(1, await _recipes.CountByUserAsync(user, None));
        Assert.False(await _recipes.HoldsMoreThanAsync(user, RecipeStorageLimit.SizeOf(recipe), new HashSet<string>(), None));
        Assert.Equal(["r-restored"], (await _recipes.GetManyAsync(user, [.. ids, "r-restored"], None)).Select(r => r.Recipe.Id));
        var page = await new CosmosRecipePages(fixture.Container).ReadPageAsync(user, new RecipeQuery(), 50, null, None);
        Assert.Equal(["r-restored"], page!.Recipes.Select(r => r.Recipe.Id));
        Assert.Equal(["r-restored"], (await _photos.ListAsync(user, None)).Select(p => p.RecipeId));
        Assert.Equal(1, await _photos.CountAsync(user, None));
        Assert.Empty(await new CosmosRecipeShareStore(fixture.Container).ListRecipeIdsAsync(user, None));
        Assert.DoesNotContain(await new CosmosPublicationStore(fixture.Container).ListAsync(None), p => p.Publication.OwnerId == user);
    }

    [Fact]
    public async Task No_other_write_touches_any_of_the_four_kinds()
    {
        var (user, ids) = await WithAllFourKindsAsync("deleted-writes");
        var before = await DocumentsAsync(user);
        foreach (var id in ids)
        {
            Assert.Null(await _recipes.GetForUpdateAsync(user, id, None));
            Assert.False(await _recipes.DeleteAsync(user, id, None));
            Assert.Equal(DeleteStatus.NotFound, await _recipes.DeleteIfMatchAsync(user, id, "\"v\"", None));
            Assert.Equal(ReplaceStatus.NotFound, (await _recipes.ReplaceAsync(TestRecipes.Make(user, id), "\"v\"", None)).Status);
            await Assert.ThrowsAsync<ArgumentException>(() => _recipes.UpsertAsync(TestRecipes.Make(user, id), None));
            Assert.Equal(MoveStatus.NotFound, (await _deleted.MoveAsync(user, id, null, Now, None)).Status);
        }

        var eraser = new CosmosUserDataEraser(fixture.Container);
        Assert.Equal(0, await eraser.DeleteAllRecordsAsync(user, None));
        Assert.Equal(1, await eraser.DeleteAllRecipesAsync(user, None));
        await _recipes.SeedSamplesOnceAsync(user, [TestRecipes.Make(user, "seed-1")], None);
        await _recipes.RestoreSamplesAsync(user, [TestRecipes.Make(user, "seed-1")], None);

        var after = await DocumentsAsync(user);
        Assert.All(ids, id => AssertJson(before[id], after[id]));
    }

    [Fact]
    public async Task Removing_all_leaves_the_users_other_documents()
    {
        var (user, ids) = await WithAllFourKindsAsync("deleted-remove-all");
        await _recipes.SeedSamplesOnceAsync(user, [], None);
        var before = await DocumentsAsync(user);

        await _deleted.RemoveAllAsync(user, None);

        Assert.Equal(before.Keys.Except(ids), (await DocumentsAsync(user)).Keys);
    }

    /// <summary>A size that cannot be read must never keep a user's data from being erased.</summary>
    [Fact]
    public async Task Removing_all_takes_headers_whose_size_is_no_whole_number()
    {
        var user = TestRecipes.NewUserId("deleted-odd-bytes");
        JsonNode?[] sizes = ["12", null, 1.5];
        for (var i = 0; i < sizes.Length; i++)
        {
            await WriteAsync(user, new JsonObject
            {
                ["id"] = "deleted-" + new string((char)('a' + i), 64),
                ["userId"] = user,
                ["docType"] = "deleted-recipe",
                ["bytes"] = sizes[i],
            });
        }

        Assert.Equal(3, (await DocumentsAsync(user)).Count);

        await _deleted.RemoveAllAsync(user, None);

        Assert.Empty(await DocumentsAsync(user));
    }

    [Theory]
    [InlineData("")]
    [InlineData("-body")]
    [InlineData("-photo")]
    public async Task Removing_one_takes_what_is_left_of_it(string gone)
    {
        var user = TestRecipes.NewUserId("deleted-part");
        await AddAsync(user, photo: TestJpeg.Photo());
        var id = await MoveAsync(_deleted, user);
        await DeleteDocumentAsync(user, id + gone);

        await _deleted.RemoveAsync(user, id, None);

        Assert.Empty(await DocumentsAsync(user));
    }

    /// <summary>A repeat of the restore still gets its answer, and the restored recipe is untouched.</summary>
    [Fact]
    public async Task Removing_one_that_was_restored_leaves_its_marker()
    {
        var user = TestRecipes.NewUserId("deleted-marker-stays");
        await AddAsync(user);
        var id = await MoveAsync(_deleted, user);
        await RestoreAsync(_deleted, user, id);

        await _deleted.RemoveAsync(user, id, None);

        Assert.Equal(new RestoredRecipe(Id, false), (await _deleted.FindAsync(user, id, None))!.RestoredAs);
        Assert.NotNull(await _recipes.GetForUpdateAsync(user, Id, None));
    }

    [Fact]
    public async Task A_header_whose_content_is_gone_is_not_found()
    {
        var user = TestRecipes.NewUserId("deleted-no-body");
        await AddAsync(user);
        var id = await MoveAsync(_deleted, user);
        await DeleteDocumentAsync(user, id + "-body");

        Assert.Null(await _deleted.FindAsync(user, id, None));
    }

    [Theory]
    [InlineData("-body")]
    [InlineData("-photo")]
    [InlineData("/../r-1")]
    public async Task An_id_of_another_form_finds_and_removes_nothing(string suffix)
    {
        var user = TestRecipes.NewUserId("deleted-form");
        await AddAsync(user, photo: TestJpeg.Photo());
        var id = await MoveAsync(_deleted, user);

        Assert.Null(await _deleted.FindAsync(user, id + suffix, None));
        Assert.Null(await _deleted.FindAsync(user, id.ToUpperInvariant(), None));
        await _deleted.RemoveAsync(user, id + suffix, None);

        Assert.Equal(3, (await DocumentsAsync(user)).Count);
    }

    /// <summary>A recipe that names a picture it does not have, as a stop in an older version could leave it.</summary>
    [Fact]
    public async Task A_recipe_that_lost_its_picture_is_moved_and_restored_without_one()
    {
        var user = TestRecipes.NewUserId("deleted-lost-photo");
        await AddAsync(user, photo: TestJpeg.Photo());
        await DeleteDocumentAsync(user, PhotoIdOf(Id));

        var id = await MoveAsync(_deleted, user);

        Assert.False((await _deleted.FindAsync(user, id, None))!.Content!.HasPhoto);
        Assert.Equal(RestoreStatus.Restored, (await RestoreAsync(_deleted, user, id)).Status);
    }

    /// <summary>A picture left behind by a recipe that is gone is not overwritten: the other id is free.</summary>
    [Fact]
    public async Task A_picture_left_under_the_old_id_sends_the_restore_to_another_one()
    {
        var user = TestRecipes.NewUserId("deleted-old-photo");
        await AddAsync(user, photo: TestJpeg.Photo(1));
        var id = await MoveAsync(_deleted, user);
        await AddAsync(user, photo: TestJpeg.Photo(2));
        await DeleteDocumentAsync(user, Id);

        Assert.Equal(RestoreStatus.IdTaken, (await RestoreAsync(_deleted, user, id)).Status);
        Assert.Equal(RestoreStatus.Restored, (await RestoreAsync(_deleted, user, id, "r-2")).Status);

        Assert.Equal(TestJpeg.Photo(1).Hash, (await _photos.GetAsync(user, "r-2", None))!.Hash);
    }

    [Fact]
    public async Task A_delete_whose_answer_is_lost_has_kept_the_recipe_and_its_repeat_finds_none()
    {
        var user = TestRecipes.NewUserId("deleted-lost-answer");
        await AddAsync(user, photo: TestJpeg.Photo());
        var handler = new FailFirstRequestsHandler(FailFirstRequestsHandler.IsBatch, HttpStatusCode.RequestTimeout, failures: 1, sendFirst: true);
        var store = new CosmosDeletedRecipeStore(Through(handler));

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => store.MoveAsync(user, Id, null, Now, None));

        Assert.Equal((RecipeStoreFailureKind.Unavailable, 1), (error.Kind, handler.Matched));
        Assert.Equal(MoveStatus.NotFound, (await store.MoveAsync(user, Id, null, Now, None)).Status);
        Assert.Single(await store.ListAsync(user, None));
    }

    [Fact]
    public async Task A_restore_whose_answer_is_lost_left_the_marker_and_one_recipe()
    {
        var user = TestRecipes.NewUserId("restored-lost-answer");
        await AddAsync(user, photo: TestJpeg.Photo());
        var id = await MoveAsync(_deleted, user);
        var handler = new FailFirstRequestsHandler(FailFirstRequestsHandler.IsBatch, HttpStatusCode.RequestTimeout, failures: 1, sendFirst: true);
        var store = new CosmosDeletedRecipeStore(Through(handler));

        await Assert.ThrowsAsync<RecipeStoreException>(() => RestoreAsync(store, user, id));

        Assert.Equal(1, handler.Matched);
        Assert.Equal(new RestoredRecipe(Id, false), (await store.FindAsync(user, id, None))!.RestoredAs);
        Assert.Equal(1, await _recipes.CountByUserAsync(user, None));
    }

    [Theory]
    [InlineData(HttpStatusCode.TooManyRequests, RecipeStoreFailureKind.Throttled)]
    [InlineData(HttpStatusCode.ServiceUnavailable, RecipeStoreFailureKind.Unavailable)]
    public async Task A_refused_batch_changes_nothing(HttpStatusCode status, RecipeStoreFailureKind kind)
    {
        var user = TestRecipes.NewUserId("deleted-refused");
        await AddAsync(user, photo: TestJpeg.Photo());
        var before = await DocumentsAsync(user);
        var handler = new FailFirstRequestsHandler(FailFirstRequestsHandler.IsBatch, status, failures: int.MaxValue);
        var store = new CosmosDeletedRecipeStore(Through(handler));

        var moving = await Assert.ThrowsAsync<RecipeStoreException>(() => store.MoveAsync(user, Id, null, Now, None));
        Assert.Equal(before.Keys, (await DocumentsAsync(user)).Keys);

        var id = await MoveAsync(_deleted, user);
        var kept = await DocumentsAsync(user);
        var restoring = await Assert.ThrowsAsync<RecipeStoreException>(() => RestoreAsync(store, user, id));
        var removing = await Assert.ThrowsAsync<RecipeStoreException>(() => store.RemoveAsync(user, id, None));

        Assert.Equal((kind, kind, kind), (moving.Kind, restoring.Kind, removing.Kind));
        Assert.Equal(kept.Keys, (await DocumentsAsync(user)).Keys);
    }

    /// <summary>Runs <paramref name="change"/> ahead of each batch, as another request between the read and the write.</summary>
    private sealed class BeforeBatchHandler(Func<int, Task> change) : RequestHandler
    {
        public int Batches { get; private set; }

        public override async Task<ResponseMessage> SendAsync(RequestMessage request, CancellationToken cancellationToken)
        {
            if (FailFirstRequestsHandler.IsBatch(request))
            {
                await change(++Batches);
            }

            return await base.SendAsync(request, cancellationToken);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_recipe_edited_just_before_the_batch_is_read_again_or_refused(bool conditional)
    {
        var user = TestRecipes.NewUserId("deleted-edit");
        var saved = await AddAsync(user);
        var handler = new BeforeBatchHandler(batch => batch > 1 ? Task.CompletedTask : AddAsync(user, notes: "edited"));
        var store = new CosmosDeletedRecipeStore(Through(handler));

        var outcome = await store.MoveAsync(user, Id, conditional ? saved.Version : null, Now, None);

        if (conditional)
        {
            Assert.Equal((new MoveOutcome(MoveStatus.Conflict), 1), (outcome, handler.Batches));
            Assert.Equal("edited", (await _recipes.GetForUpdateAsync(user, Id, None))!.Recipe.Notes);
            Assert.Empty(await store.ListAsync(user, None));
        }
        else
        {
            Assert.Equal((MoveStatus.Moved, 2), (outcome.Status, handler.Batches));
            Assert.Equal("edited", (await store.FindAsync(user, outcome.DeletedId!, None))!.Content!.Recipe.Notes);
            Assert.Single(await store.ListAsync(user, None));
        }
    }

    [Fact]
    public async Task A_recipe_that_changes_every_time_is_kept_and_the_store_unavailable()
    {
        var user = TestRecipes.NewUserId("deleted-busy");
        await AddAsync(user);
        var handler = new BeforeBatchHandler(batch => AddAsync(user, notes: $"edit {batch}"));

        var error = await Assert.ThrowsAsync<RecipeStoreException>(
            () => new CosmosDeletedRecipeStore(Through(handler)).MoveAsync(user, Id, null, Now, None));

        Assert.Equal((RecipeStoreFailureKind.Unavailable, 3), (error.Kind, handler.Batches));
        Assert.Equal([Id], (await DocumentsAsync(user)).Keys);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_recipe_or_picture_that_goes_just_before_the_batch_is_no_conflict(bool photoOnly)
    {
        var user = TestRecipes.NewUserId("deleted-goes");
        var saved = await AddAsync(user, photo: TestJpeg.Photo());
        var handler = new BeforeBatchHandler(
            batch => batch > 1 ? Task.CompletedTask : DeleteDocumentAsync(user, photoOnly ? PhotoIdOf(Id) : Id));

        var outcome = await new CosmosDeletedRecipeStore(Through(handler)).MoveAsync(user, Id, saved.Version, Now, None);

        Assert.Equal(photoOnly ? MoveStatus.Moved : MoveStatus.NotFound, outcome.Status);
        Assert.Null(await _recipes.GetForUpdateAsync(user, Id, None));
        Assert.Equal(photoOnly ? 1 : 0, (await _deleted.ListAsync(user, None)).Count);
    }

    /// <summary>
    /// The largest recipe the app saves, in letters that take six bytes each as stored, with the longest
    /// title and the largest picture. One batch each way: a batch is all or nothing, two would not be.
    /// </summary>
    [Fact]
    [Trait(EmulatorLargeBatch.Trait, EmulatorLargeBatch.Value)]
    public async Task The_largest_recipe_with_the_largest_photo_moves_and_comes_back_in_one_batch()
    {
        var user = TestRecipes.NewUserId("deleted-largest");
        var photo = LargestPhoto();
        var recipe = TestRecipes.Make(user, Id, title: new string('é', 200)) with { Photo = photo.Hash };
        var room = RecipeBatchLimit.MaxBatchBytes - RecipeBatchLimit.SerializedBytes([recipe]);
        recipe = recipe with { Notes = new string('é', (int)(room / 6)) + new string('n', (int)(room % 6)) };
        Assert.Equal(RecipeBatchLimit.MaxBatchBytes, RecipeBatchLimit.SerializedBytes([recipe]));
        var added = Assert.Single(await _recipes.AddRangeAsync(user, [recipe with { Photo = null }], None));
        Assert.Equal(ReplaceStatus.Replaced, (await _photos.TrySaveAsync(recipe, added.Version, photo, None)).Status);
        var before = await DocumentsAsync(user);
        var recorder = new RequestChargeRecorder();
        var container = Through(recorder);
        var counting = new CosmosDeletedRecipeStore(container);

        var id = await MoveAsync(counting, user);

        output.WriteLine($"DELETED RU, the largest recipe and photo: delete {recorder.Charge:0.00} over {recorder.Requests} request(s), {Assert.Single(await _deleted.ListAsync(user, None)).Bytes} bytes");
        Assert.Equal(3, recorder.Requests);
        Assert.Equal([id, id + "-body", id + "-photo"], (await DocumentsAsync(user)).Keys);

        var found = (await counting.FindAsync(user, id, None))!;
        recorder.Reset();
        Assert.Equal(RestoreStatus.Restored, (await counting.TryRestoreAsync(user, id, found, Id, None)).Status);

        output.WriteLine($"DELETED RU, the largest recipe and photo: restore {recorder.Charge:0.00} over {recorder.Requests} request(s)");
        Assert.Equal(3, recorder.Requests);
        var after = await DocumentsAsync(user);
        AssertJson(before[Id], after[Id]);
        AssertJson(before[PhotoIdOf(Id)], after[PhotoIdOf(Id)]);

        // For comparison: what the same delete costs when nothing is kept.
        recorder.Reset();
        Assert.True(await new CosmosRecipeRepository(container, TimeProvider.System).DeleteAsync(user, Id, None));
        output.WriteLine($"DELETED RU, the largest recipe and photo: the delete without keeping it {recorder.Charge:0.00} over {recorder.Requests} request(s)");
    }

    /// <summary>What a list full of the largest entries costs to empty follows from this one.</summary>
    [Fact]
    [Trait(EmulatorLargeBatch.Trait, EmulatorLargeBatch.Value)]
    public async Task Emptying_a_very_large_entry_is_measured()
    {
        var user = TestRecipes.NewUserId("deleted-empty-large");
        await AddAsync(user, photo: LargestPhoto(), notes: new string('n', 1_700_000));
        await MoveAsync(_deleted, user);
        var bytes = Assert.Single(await _deleted.ListAsync(user, None)).Bytes;
        var recorder = new RequestChargeRecorder();

        await new CosmosDeletedRecipeStore(Through(recorder)).RemoveAllAsync(user, None);

        output.WriteLine(
            $"DELETED RU, emptying one entry of {bytes} bytes: {recorder.Charge:0.00} over {recorder.Requests} request(s), {recorder.Charge * 20_000_000 / bytes:0} for 20 MB of such (emulator, {DateTime.UtcNow:yyyy-MM-dd})");
        Assert.Empty(await DocumentsAsync(user));
    }

    /// <summary>As an older version, without today's limits, could have stored it.</summary>
    [Fact]
    public async Task A_recipe_too_large_to_keep_is_not_deleted()
    {
        var user = TestRecipes.NewUserId("deleted-too-large");
        var photo = LargestPhoto();
        await AddAsync(user, notes: new string('n', 1_900_000));
        var recipe = (await DocumentsAsync(user))[Id];
        recipe["photo"] = photo.Hash;
        await WriteAsync(user, recipe);
        await WriteAsync(user, new JsonObject
        {
            ["id"] = PhotoIdOf(Id),
            ["userId"] = user,
            ["docType"] = "photo",
            ["recipeId"] = Id,
            ["hash"] = photo.Hash,
            ["data"] = Convert.ToBase64String(photo.Bytes.Span),
        });

        await Assert.ThrowsAsync<DeletedRecipeTooLargeException>(() => _deleted.MoveAsync(user, Id, null, Now, None));

        Assert.Equal(new[] { Id, PhotoIdOf(Id) }.Order(StringComparer.Ordinal), (await DocumentsAsync(user)).Keys);
    }

    /// <summary>An ordinary recipe. Today's delete is measured beside it, for comparison.</summary>
    [Theory]
    [InlineData(false, 60)]
    [InlineData(true, 250)]
    public async Task A_delete_and_a_restore_cost_what_was_planned(bool withPhoto, double most)
    {
        var user = TestRecipes.NewUserId("deleted-ru");
        var photo = withPhoto ? LargestPhoto() : null;
        var notes = new string('n', 1_200);
        var recorder = new RequestChargeRecorder();
        var container = Through(recorder);
        var store = new CosmosDeletedRecipeStore(container);
        var label = withPhoto ? "with a 100 KB photo" : "without a photo";
        await AddAsync(user, photo: photo, notes: notes);
        recorder.Reset();
        Assert.True(await new CosmosRecipeRepository(container, TimeProvider.System).DeleteAsync(user, Id, None));
        output.WriteLine($"DELETED RU {label}: the delete without keeping it {recorder.Charge:0.00} over {recorder.Requests} request(s)");

        await AddAsync(user, photo: photo, notes: notes);
        recorder.Reset();
        var id = await MoveAsync(store, user);
        var delete = Measured("delete");

        recorder.Reset();
        var found = (await store.FindAsync(user, id, None))!;
        Measured("find");
        Assert.Equal(RestoreStatus.Restored, (await store.TryRestoreAsync(user, id, found, Id, None)).Status);
        var restore = Measured("find and restore");

        var again = await MoveAsync(store, user);
        recorder.Reset();
        await store.RemoveAsync(user, again, None);
        Measured("delete forever");

        Assert.InRange(delete, double.Epsilon, most);
        Assert.InRange(restore, double.Epsilon, most);

        double Measured(string what)
        {
            output.WriteLine(
                $"DELETED RU {label}: {what} {recorder.Charge:0.00} over {recorder.Requests} request(s) (emulator, {DateTime.UtcNow:yyyy-MM-dd})");
            return recorder.Charge;
        }
    }

    /// <summary>
    /// One recipe that was deleted, and 99 copies of its documents under other ids, written one by one: the
    /// emulator sometimes cuts off a run of large batches (see <see cref="EmulatorLargeBatch"/>).
    /// </summary>
    private async Task KeepAsync(int count, string userId, JpegPhoto? photo, string notes)
    {
        await AddAsync(userId, photo: photo, notes: notes);
        var id = await MoveAsync(_deleted, userId);
        var documents = await DocumentsAsync(userId);
        for (var i = 1; i < count; i++)
        {
            var copyId = "deleted-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"copy {i}")));
            foreach (var (key, document) in documents)
            {
                var copy = document.DeepClone().AsObject();
                copy["id"] = copyId + key[id.Length..];
                await WriteThroughDropsAsync(userId, copy);
            }
        }
    }

    /// <summary>Sets up only, never what is tested. The same upsert again stores the same document.</summary>
    private async Task WriteThroughDropsAsync(string userId, JsonObject document)
    {
        const int attempts = 10;
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                await WriteAsync(userId, document);
                return;
            }
            catch (Exception error) when (
                attempt < attempts
                && error is HttpRequestException or CosmosException { StatusCode: HttpStatusCode.RequestTimeout })
            {
                // The emulator closed the connection during a large upload or never answered it, now and then
                // (docs/setup.md, "Why the emulator tests are run this way"). The last attempt is not caught.
                await Task.Delay(TimeSpan.FromMilliseconds(200));
            }
        }
    }

    /// <summary>
    /// 100 recipes of 200 KB, 20 MB together: the list must not read them. Emptying a full list is measured
    /// with it: the web app waits 90 seconds.
    /// </summary>
    [Fact]
    public async Task The_list_of_100_costs_the_same_however_large_the_recipes_are()
    {
        var user = TestRecipes.NewUserId("deleted-list-ru");
        await KeepAsync(100, user, photo: null, notes: new string('n', 199_500));

        var recorder = new RequestChargeRecorder();
        var store = new CosmosDeletedRecipeStore(Through(recorder));
        var list = await store.ListAsync(user, None);

        output.WriteLine(
            $"DELETED RU, the list of 100 with {list.Sum(d => d.Bytes)} bytes: {recorder.Charge:0.00} over {recorder.Requests} request(s) (emulator, {DateTime.UtcNow:yyyy-MM-dd})");
        Assert.Equal(100, list.Count);
        Assert.InRange(recorder.Charge, double.Epsilon, 30);

        recorder.Reset();
        var clock = Stopwatch.StartNew();
        await store.RemoveAllAsync(user, None);
        clock.Stop();
        output.WriteLine(
            $"DELETED RU, emptying the same 100: {recorder.Charge:0.00} over {recorder.Requests} request(s) in {clock.Elapsed.TotalSeconds:0.0} s, {recorder.Charge / clock.Elapsed.TotalSeconds:0} RU/s (emulator, {DateTime.UtcNow:yyyy-MM-dd})");

        // Never over 300 RU/s, but for the last delete, which nothing waits for.
        Assert.True(clock.Elapsed.TotalSeconds >= 0.9 * (recorder.Charge - 200) / 300, $"Took only {clock.Elapsed}.");
    }

    /// <summary>
    /// 100 recipes with the largest picture, with list reads beside it. The time is written down too: the
    /// charge for each second says whether the service would throttle, which the emulator may not do.
    /// <para>
    /// The reader pauses as a person does. Without a pause it sent some 200 lists a second, and the emulator
    /// then stopped answering it and the deletes alike, in about half of the runs: both requests were open for
    /// 11 seconds on connections of their own, and the delete got a 408 (measured at the HTTP client, 2027-01-01).
    /// </para>
    /// </summary>
    [Fact]
    public async Task Emptying_100_with_photos_does_not_stop_a_list_read_beside_it()
    {
        var user = TestRecipes.NewUserId("deleted-empty-ru");
        var reader = TestRecipes.NewUserId("deleted-empty-reader");
        await AddAsync(reader);
        await KeepAsync(100, user, LargestPhoto(), notes: "");

        var recorder = new RequestChargeRecorder();
        var store = new CosmosDeletedRecipeStore(Through(recorder));
        var clock = Stopwatch.StartNew();
        var emptying = store.RemoveAllAsync(user, None);
        var lists = 0;
        var slowest = TimeSpan.Zero;
        while (!emptying.IsCompleted)
        {
            var started = clock.Elapsed;
            Assert.Single(await _recipes.ListVersionedByUserAsync(reader, None));
            lists++;
            var took = clock.Elapsed - started;
            slowest = took > slowest ? took : slowest;
            await Task.WhenAny(emptying, Task.Delay(TimeSpan.FromMilliseconds(250)));
        }

        await emptying;
        clock.Stop();
        output.WriteLine(
            $"DELETED RU, emptying 100 with photos: {recorder.Charge:0.00} over {recorder.Requests} request(s) in {clock.Elapsed.TotalSeconds:0.0} s, {recorder.Charge / clock.Elapsed.TotalSeconds:0} RU/s, {lists} lists beside it, the slowest {slowest.TotalMilliseconds:0} ms (emulator, {DateTime.UtcNow:yyyy-MM-dd})");
        Assert.True(lists > 1);

        // Paced at 200 RU/s on average, but for the last delete, which nothing waits for.
        Assert.True(clock.Elapsed.TotalSeconds >= 0.9 * (recorder.Charge - 100) / 200, $"Took only {clock.Elapsed}.");
        Assert.Empty(await DocumentsAsync(user));
    }

    /// <summary>
    /// One pace for all: neither several users at the same moment nor one user's requests add up. Only four at
    /// once: with ten the emulator itself crashed every time (its "Last Chance", see docs/setup.md). Ten are
    /// tested without it, in CosmosErasePaceTests.
    /// </summary>
    [Fact]
    public async Task Erases_at_the_same_moment_keep_one_pace_together()
    {
        var users = Enumerable.Range(0, 3).Select(i => TestRecipes.NewUserId($"deleted-erase-{i}")).ToList();
        // About 6 seconds of erasing in all: whoever waits over 15 (CosmosErasePace.MaxWait) is refused.
        await KeepAsync(6, users[0], LargestPhoto(), notes: "");
        var documents = (await DocumentsAsync(users[0])).Values;
        foreach (var user in users.Skip(1))
        {
            foreach (var document in documents)
            {
                var copy = document.DeepClone().AsObject();
                copy["userId"] = user;
                await WriteThroughDropsAsync(user, copy);
            }
        }

        var recorder = new RequestChargeRecorder();
        var store = new CosmosDeletedRecipeStore(Through(recorder));
        var clock = Stopwatch.StartNew();

        // All of them succeed: a list that another request has emptied meanwhile is an empty list.
        await Task.WhenAll(users.Concat(Enumerable.Repeat(users[0], 1)).Select(user => store.RemoveAllAsync(user, None)));

        clock.Stop();
        output.WriteLine(
            $"DELETED RU, 4 erases at once: {recorder.Charge:0.00} over {recorder.Requests} request(s) in {clock.Elapsed.TotalSeconds:0.0} s, {recorder.Charge / clock.Elapsed.TotalSeconds:0} RU/s (emulator, {DateTime.UtcNow:yyyy-MM-dd})");
        foreach (var user in users)
        {
            Assert.Empty(await DocumentsAsync(user));
        }

        // 200 RU/s. Not paced: the last delete, and the small reads of the lists.
        Assert.True(clock.Elapsed.TotalSeconds >= 0.9 * (recorder.Charge - 200) / 200, $"Took only {clock.Elapsed}.");
    }
}
