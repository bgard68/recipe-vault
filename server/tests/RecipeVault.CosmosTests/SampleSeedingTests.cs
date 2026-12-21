using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.Samples;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// Every new account gets the catalog's sample recipes once, recorded by a marker document in the
/// user's partition; deleting samples does not bring them back, and restoring is explicit. These
/// run the real transactional batches and the 409 race against Cosmos DB (the emulator).
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class SampleSeedingTests(CosmosEmulatorFixture fixture)
{
    private static readonly CancellationToken None = CancellationToken.None;

    private static readonly DateTimeOffset Now = new(2026, 3, 4, 5, 6, 7, 890, TimeSpan.Zero);

    private readonly SampleRecipeCatalog _catalog = new();

    private IReadOnlyList<string> CatalogIds(string userId) =>
        _catalog.ForUser(userId).Select(r => r.Id).Order(StringComparer.Ordinal).ToList();

    private static List<string> Ids(IEnumerable<Recipe> recipes) =>
        recipes.Select(r => r.Id).Order(StringComparer.Ordinal).ToList();

    [Fact]
    public async Task First_seed_adds_every_catalog_sample_and_the_marker_is_not_listed()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("first");
        Assert.NotEmpty(CatalogIds(userId));

        var seeded = await repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None);

        Assert.True(seeded);
        var listed = (await repository.ListVersionedByUserAsync(userId, None)).Recipes();
        Assert.Equal(CatalogIds(userId), Ids(listed));
        Assert.DoesNotContain(listed, r => r.Id == TestRecipes.MarkerId);
        Assert.All(listed, r => Assert.Equal(userId, r.UserId));
    }

    [Fact]
    public async Task A_second_seed_changes_nothing()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("second");
        Assert.True(await repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None));
        var before = await VersionsAsync(repository, userId);
        var markerBefore = await MarkerETagAsync(userId);

        var seeded = await repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None);

        Assert.False(seeded);
        Assert.Equal(before, await VersionsAsync(repository, userId));
        Assert.Equal(markerBefore, await MarkerETagAsync(userId));
    }

    [Fact]
    public async Task Deleting_every_recipe_then_seeding_again_re_adds_nothing()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("emptied");
        Assert.True(await repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None));
        foreach (var recipe in (await repository.ListVersionedByUserAsync(userId, None)).Recipes())
        {
            Assert.True(await repository.DeleteAsync(userId, recipe.Id, None));
        }

        var seeded = await repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None);

        Assert.False(seeded);
        Assert.Empty((await repository.ListVersionedByUserAsync(userId, None)).Recipes());
    }

    [Fact]
    public async Task Concurrent_seeds_succeed_exactly_once_and_add_the_samples_once()
    {
        const int ConcurrentSeeds = 8;
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("race");

        var results = await Task.WhenAll(Enumerable.Range(0, ConcurrentSeeds)
            .Select(_ => Task.Run(() => repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None))));

        Assert.Single(results, seeded => seeded);
        Assert.Equal(CatalogIds(userId), Ids((await repository.ListVersionedByUserAsync(userId, None)).Recipes()));
    }

    [Fact]
    public async Task A_seed_that_timed_out_without_saving_is_retried_once_and_seeds()
    {
        var handler = new FailFirstRequestsHandler(FailFirstRequestsHandler.IsBatch, HttpStatusCode.RequestTimeout, failures: 1);
        var repository = fixture.RepositoryWith(handler);
        var userId = TestRecipes.NewUserId("timeout-unsaved");

        var seeded = await repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None);

        Assert.True(seeded);
        Assert.Equal(2, handler.Matched);
        Assert.Equal(CatalogIds(userId), Ids((await fixture.Repository().ListVersionedByUserAsync(userId, None)).Recipes()));
    }

    [Fact]
    public async Task A_seed_that_timed_out_after_saving_is_not_saved_twice()
    {
        var handler = new FailFirstRequestsHandler(FailFirstRequestsHandler.IsBatch, HttpStatusCode.RequestTimeout, failures: 1, sendFirst: true);
        var repository = fixture.RepositoryWith(handler);
        var userId = TestRecipes.NewUserId("timeout-saved");

        var seeded = await repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None);

        // The first batch committed, so the retry finds the marker and sends no second batch.
        Assert.False(seeded);
        Assert.Equal(1, handler.Matched);
        Assert.Equal(CatalogIds(userId), Ids((await fixture.Repository().ListVersionedByUserAsync(userId, None)).Recipes()));
        Assert.Equal(HttpStatusCode.OK, await MarkerStatusAsync(userId));
    }

    [Fact]
    public async Task A_408_on_the_marker_read_is_thrown_and_retried_the_same_way()
    {
        // The marker read answers 408, which EnsureSuccessStatusCode throws as a CosmosException:
        // the retry's other path, besides a batch's 408 status.
        var handler = new FailFirstRequestsHandler(FailFirstRequestsHandler.IsMarkerRead, HttpStatusCode.RequestTimeout, failures: 1);
        var repository = fixture.RepositoryWith(handler);
        var userId = TestRecipes.NewUserId("timeout-read");

        var seeded = await repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None);

        Assert.True(seeded);
        Assert.Equal(2, handler.Matched);
        Assert.Equal(CatalogIds(userId), Ids((await fixture.Repository().ListVersionedByUserAsync(userId, None)).Recipes()));
    }

    [Fact]
    public async Task A_second_408_reaches_the_caller_and_nothing_is_saved()
    {
        var handler = new FailFirstRequestsHandler(FailFirstRequestsHandler.IsBatch, HttpStatusCode.RequestTimeout, failures: 2);
        var repository = fixture.RepositoryWith(handler);
        var userId = TestRecipes.NewUserId("timeout-twice");

        var failure = await Assert.ThrowsAsync<CosmosBatchException>(
            () => repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None));

        Assert.Equal(HttpStatusCode.RequestTimeout, failure.StatusCode);
        Assert.Equal(2, handler.Matched);
        Assert.Empty((await fixture.Repository().ListVersionedByUserAsync(userId, None)).Recipes());
        Assert.Equal(HttpStatusCode.NotFound, await MarkerStatusAsync(userId));
    }

    [Fact]
    public async Task Other_batch_failures_are_not_retried()
    {
        var handler = new FailFirstRequestsHandler(FailFirstRequestsHandler.IsBatch, HttpStatusCode.ServiceUnavailable, failures: 1);
        var repository = fixture.RepositoryWith(handler);
        var userId = TestRecipes.NewUserId("unavailable");

        var failure = await Assert.ThrowsAsync<CosmosBatchException>(
            () => repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None));

        Assert.Equal(HttpStatusCode.ServiceUnavailable, failure.StatusCode);
        Assert.Equal(1, handler.Matched);
        Assert.Empty((await fixture.Repository().ListVersionedByUserAsync(userId, None)).Recipes());
    }

    [Fact]
    public async Task The_marker_is_not_found_by_any_recipe_operation_and_survives_them()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("reserved");
        Assert.True(await repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None));
        var markerETag = await MarkerETagAsync(userId);
        var asRecipe = TestRecipes.Make(userId, TestRecipes.MarkerId, title: "Overwritten marker");

        Assert.Null(await repository.GetByIdAsync(userId, TestRecipes.MarkerId, None));
        Assert.Null(await repository.GetForUpdateAsync(userId, TestRecipes.MarkerId, None));
        Assert.Equal(ReplaceStatus.NotFound, (await repository.ReplaceAsync(asRecipe, markerETag, None)).Status);
        Assert.False(await repository.DeleteAsync(userId, TestRecipes.MarkerId, None));
        await Assert.ThrowsAsync<ArgumentException>(() => repository.UpsertAsync(asRecipe, None));

        Assert.Equal(markerETag, await MarkerETagAsync(userId));
    }

    [Fact]
    public async Task Restoring_missing_samples_keeps_edits_and_restoring_all_puts_the_originals_back()
    {
        var repository = fixture.Repository();
        var service = new RecipeService(repository, _catalog, new FakeTimeProvider(Now));
        var userId = TestRecipes.NewUserId("restore");
        var originals = _catalog.ForUser(userId);
        var edited = originals[0];
        var deleted = originals[1];
        Assert.True(await repository.SeedSamplesOnceAsync(userId, originals, None));
        var read = await repository.GetForUpdateAsync(userId, edited.Id, None);
        Assert.Equal(ReplaceStatus.Replaced, (await repository.ReplaceAsync(read!.Recipe with { Title = "My version" }, read.Version, None)).Status);
        Assert.True(await repository.DeleteAsync(userId, deleted.Id, None));
        await repository.UpsertAsync(TestRecipes.Make(userId, "mine", title: "Not a sample"), None);

        var restoredMissing = await service.RestoreSamplesAsync(userId, SampleRestoreMode.Missing, None);

        Assert.Equal([deleted.Id], restoredMissing.Value!.Select(r => r.Id));
        Assert.Equal(deleted.Title, (await repository.GetByIdAsync(userId, deleted.Id, None))!.Title);
        Assert.Equal("My version", (await repository.GetByIdAsync(userId, edited.Id, None))!.Title);

        var restoredAll = await service.RestoreSamplesAsync(userId, SampleRestoreMode.Reset, None);

        Assert.Equal(CatalogIds(userId), Ids(restoredAll.Value!));
        Assert.Equal(edited.Title, (await repository.GetByIdAsync(userId, edited.Id, None))!.Title);
        var listed = (await repository.ListVersionedByUserAsync(userId, None)).Recipes();
        Assert.Equal(CatalogIds(userId).Append("mine").Order(StringComparer.Ordinal), Ids(listed));
        Assert.Equal("Not a sample", listed.Single(r => r.Id == "mine").Title);
    }

    [Fact]
    public async Task Seeding_never_overwrites_an_existing_recipe_that_has_a_sample_id()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("existing");
        var samples = _catalog.ForUser(userId);
        await repository.UpsertAsync(samples[0] with { Title = "My custom one" }, None);

        var seeded = await repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None);

        Assert.True(seeded);
        Assert.Equal("My custom one", (await repository.GetByIdAsync(userId, samples[0].Id, None))!.Title);
        Assert.Equal(CatalogIds(userId), Ids((await repository.ListVersionedByUserAsync(userId, None)).Recipes()));
    }

    [Fact]
    public async Task The_marker_document_holds_id_userId_docType_and_seededAt_only()
    {
        var repository = fixture.Repository(new FakeTimeProvider(Now));
        var userId = TestRecipes.NewUserId("shape");
        Assert.True(await repository.SeedSamplesOnceAsync(userId, _catalog.ForUser(userId), None));

        using var response = await fixture.Container.ReadItemStreamAsync(TestRecipes.MarkerId, new PartitionKey(userId));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var document = await JsonDocument.ParseAsync(response.Content);
        var root = document.RootElement;

        // Cosmos adds its own system properties, which all start with an underscore.
        var ownProperties = root.EnumerateObject().Select(p => p.Name).Where(n => !n.StartsWith('_')).Order(StringComparer.Ordinal);
        Assert.Equal(["docType", "id", "seededAt", "userId"], ownProperties);
        Assert.Equal(TestRecipes.MarkerId, root.GetProperty("id").GetString());
        Assert.Equal(userId, root.GetProperty("userId").GetString());
        Assert.Equal("samples-marker", root.GetProperty("docType").GetString());
        Assert.Equal(IsoTimestamp.Format(Now), root.GetProperty("seededAt").GetString());
    }

    /// <summary>Each listed recipe's id and ETag: any write changes the ETag.</summary>
    private static async Task<List<string>> VersionsAsync(IRecipeRepository repository, string userId)
    {
        var versions = new List<string>();
        foreach (var recipe in (await repository.ListVersionedByUserAsync(userId, None)).Recipes())
        {
            var read = await repository.GetForUpdateAsync(userId, recipe.Id, None);
            versions.Add($"{recipe.Id}={read!.Version}");
        }

        versions.Sort(StringComparer.Ordinal);
        return versions;
    }

    private async Task<HttpStatusCode> MarkerStatusAsync(string userId)
    {
        using var response = await fixture.Container.ReadItemStreamAsync(TestRecipes.MarkerId, new PartitionKey(userId));
        return response.StatusCode;
    }

    private async Task<string> MarkerETagAsync(string userId)
    {
        using var response = await fixture.Container.ReadItemStreamAsync(TestRecipes.MarkerId, new PartitionKey(userId));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return response.Headers.ETag;
    }
}
