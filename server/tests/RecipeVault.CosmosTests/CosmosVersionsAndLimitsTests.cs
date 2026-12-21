using System.Net;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Samples;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// Against Cosmos DB (the emulator): every multi-recipe read and write returns the version a point
/// read gives (the document's ETag), the recipe count leaves out the marker and key records, the
/// per-user cap holds through the services, and a batch too large for Cosmos's 2 MB limit is
/// refused before it is sent, with nothing written.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosVersionsAndLimitsTests(CosmosEmulatorFixture fixture)
{
    private static readonly CancellationToken None = CancellationToken.None;

    private readonly FakeTimeProvider _clock = new(new DateTimeOffset(2026, 3, 4, 5, 6, 7, TimeSpan.Zero));

    private static async Task AssertMatchesPointReads(IRecipeRepository repository, string userId, IEnumerable<VersionedRecipe> recipes)
    {
        foreach (var recipe in recipes)
        {
            var read = await repository.GetForUpdateAsync(userId, recipe.Recipe.Id, None);
            Assert.NotNull(read);
            Assert.Equal(read.Version, recipe.Version);
            Assert.Equal(read.Recipe.Title, recipe.Recipe.Title);
        }
    }

    [Fact]
    public async Task List_get_many_add_range_and_restore_versions_are_the_point_read_etags()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("versions");
        var added = await repository.AddRangeAsync(userId, [TestRecipes.Make(userId, "a"), TestRecipes.Make(userId, "b")], None);
        var keyed = await repository.AddRangeIfAbsentAsync(userId, [TestRecipes.Make(userId, "c")], None);
        var restored = await repository.RestoreSamplesAsync(userId, new SampleRecipeCatalog().ForUser(userId), None);

        await AssertMatchesPointReads(repository, userId, added);
        await AssertMatchesPointReads(repository, userId, keyed!);
        await AssertMatchesPointReads(repository, userId, restored);
        var many = await repository.GetManyAsync(userId, ["b", "a"], None);
        Assert.Equal(["b", "a"], many.Select(v => v.Recipe.Id));
        await AssertMatchesPointReads(repository, userId, many);

        var listed = await repository.ListVersionedByUserAsync(userId, None);
        // Every recipe written, and newest updatedAt first.
        Assert.Equal(
            added.Concat(keyed!).Concat(restored).Select(v => v.Recipe.Id).Order(StringComparer.Ordinal),
            listed.Select(v => v.Recipe.Id).Order(StringComparer.Ordinal));
        Assert.Equal(
            listed.OrderByDescending(v => v.Recipe.UpdatedAt, StringComparer.Ordinal).Select(v => v.Recipe.Id),
            listed.Select(v => v.Recipe.Id));
        Assert.Equal(3 + restored.Count, listed.Count);
        await AssertMatchesPointReads(repository, userId, listed);
    }

    [Fact]
    public async Task A_listed_etag_works_as_the_version_of_a_conditional_replace()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("list-ifmatch");
        await repository.UpsertAsync(TestRecipes.Make(userId, "r-1"), None);
        var listed = Assert.Single(await repository.ListVersionedByUserAsync(userId, None));

        var outcome = await repository.ReplaceAsync(listed.Recipe with { Title = "Edited" }, listed.Version, None);

        Assert.Equal(ReplaceStatus.Replaced, outcome.Status);
    }

    [Fact]
    public async Task Count_leaves_out_the_samples_marker_and_key_records()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("count");
        Assert.Equal(0, await repository.CountByUserAsync(userId, None));

        await repository.AddRangeAsync(userId, [TestRecipes.Make(userId, "a"), TestRecipes.Make(userId, "b")], None);
        await repository.SeedSamplesOnceAsync(userId, [], None);
        var record = new IdempotencyRecord(
            IdempotencyKey.RecordId(userId, IdempotentOperation.Create, "count-key-00000001"),
            userId,
            "create",
            "hash",
            IdempotencyRecord.Pending,
            DateTimeOffset.UtcNow,
            DateTimeOffset.UtcNow);
        Assert.NotNull(await fixture.IdempotencyStore().TryCreateAsync(record, None));
        await repository.UpsertAsync(TestRecipes.Make(TestRecipes.NewUserId("other"), "c"), None);

        Assert.Equal(2, await repository.CountByUserAsync(userId, None));
    }

    [Fact]
    [Trait(EmulatorLargeBatch.Trait, EmulatorLargeBatch.Value)]
    public async Task The_cap_holds_on_create_import_restore_and_keyed_writes()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("cap");
        var service = new RecipeService(repository, new SampleRecipeCatalog(), _clock);
        var keyed = new IdempotentRecipeService(repository, fixture.IdempotencyStore(), _clock);
        for (var batch = 0; batch < RecipeService.MaxRecipesPerUser / RecipeService.MaxImportCount; batch++)
        {
            await repository.AddRangeAsync(
                userId,
                Enumerable.Range(0, RecipeService.MaxImportCount).Select(i => TestRecipes.Make(userId, $"r-{batch}-{i}")).ToList(),
                None);
        }

        Assert.Equal(RecipeService.MaxRecipesPerUser, await repository.CountByUserAsync(userId, None));
        Assert.Equal(RecipeResultStatus.LimitReached, (await service.CreateAsync(userId, new RecipeInput(Title: "T"), None)).Status);
        Assert.Equal(RecipeResultStatus.LimitReached, (await service.ImportAsync(userId, [new RecipeInput(Title: "T")], None)).Status);
        Assert.Equal(RecipeResultStatus.LimitReached, (await service.RestoreSamplesAsync(userId, SampleRestoreMode.Missing, None)).Status);
        Assert.Equal(RecipeResultStatus.LimitReached, (await keyed.CreateAsync(userId, "cosmos-cap-key-0001", new RecipeInput(Title: "T"), None)).Result.Status);
        Assert.Equal(RecipeResultStatus.LimitReached, (await keyed.ImportAsync(userId, "cosmos-cap-key-0002", [new RecipeInput(Title: "T")], None)).Result.Status);
        Assert.Equal(RecipeService.MaxRecipesPerUser, await repository.CountByUserAsync(userId, None));
    }

    /// <summary>
    /// 100 recipes of 5,000 'é' of notes: under the 1 MiB import body, about 3 MB as stored
    /// (\u00e9 each). Refused by the size check before the batch is sent; nothing is written.
    /// </summary>
    [Fact]
    public async Task A_non_ascii_import_too_large_for_one_batch_is_refused_before_it_is_sent()
    {
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("too-large");
        var recipes = Enumerable.Range(1, 100)
            .Select(i => TestRecipes.Make(userId, $"r-{i}") with { Notes = new string('é', 5000) })
            .ToList();

        await Assert.ThrowsAsync<RecipeBatchTooLargeException>(() => repository.AddRangeAsync(userId, recipes, None));
        await Assert.ThrowsAsync<RecipeBatchTooLargeException>(() => repository.AddRangeIfAbsentAsync(userId, recipes, None));

        Assert.Equal(0, await repository.CountByUserAsync(userId, None));
    }

    /// <summary>
    /// Why the size check exists: the same batch sent to Cosmos DB without it is refused by the
    /// store itself, which before the check reached the client as a 500. Sent directly through
    /// the container, bypassing the repository.
    /// <para>
    /// The refusal reaches the client in one of two ways. Usually the store answers 413. Sometimes
    /// the Linux emulator closes the connection while the oversized batch is still uploading, and
    /// the client sees that transport abort instead (2 of 9 full runs on 2026-12-20, with the
    /// emulator still running afterwards). The owner approved counting both as refused. Any other
    /// outcome fails the test, and either way nothing may have been written.
    /// </para>
    /// </summary>
    [Fact]
    public async Task Cosmos_itself_refuses_that_batch()
    {
        var userId = TestRecipes.NewUserId("too-large-raw");

        // Its own client, disposed at the end: a connection the emulator cuts mid-upload must not
        // be reused by the next test (see CosmosEmulatorFixture.OwnClient).
        var (client, container) = fixture.OwnClient();
        using var ownClient = client;
        var batch = container.CreateTransactionalBatch(new Microsoft.Azure.Cosmos.PartitionKey(userId));
        foreach (var recipe in Enumerable.Range(1, 100).Select(i => TestRecipes.Make(userId, $"r-{i}") with { Notes = new string('é', 5000) }))
        {
            batch.CreateItem(recipe);
        }

        try
        {
            using var response = await batch.ExecuteAsync(None);
            Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
        }
        catch (HttpRequestException e) when (e.InnerException is IOException)
        {
            // Only the transport abort described above is caught: the emulator dropped the
            // oversized upload instead of answering 413. The store still refused the batch, which
            // the count below checks. Every other exception still fails the test.
        }

        Assert.Equal(0, await fixture.Repository().CountByUserAsync(userId, None));
    }

    /// <summary>
    /// The other side of the limit: a batch whose estimated size is just under
    /// <see cref="RecipeBatchLimit.MaxBatchBytes"/> is accepted by Cosmos DB and saved whole. This
    /// shows the estimate leaves real headroom under the store's 2 MB limit (its own comment calls
    /// that headroom "not a measured bound"), and that the refusal above comes from the size, not
    /// from some other emulator fault.
    /// </summary>
    [Fact]
    [Trait(EmulatorLargeBatch.Trait, EmulatorLargeBatch.Value)]
    public async Task A_batch_just_under_the_size_limit_is_accepted_and_saved_whole()
    {
        const int count = 90;
        var repository = fixture.Repository();
        var userId = TestRecipes.NewUserId("just-under");
        List<Recipe> WithNotes(int length) => Enumerable.Range(1, count)
            .Select(i => TestRecipes.Make(userId, $"r-{i}") with { Notes = new string('é', length) })
            .ToList();

        // Measure what one 'é' of notes adds across the batch, rather than assuming its escaping.
        var empty = RecipeBatchLimit.SerializedBytes(WithNotes(0));
        var perChar = (RecipeBatchLimit.SerializedBytes(WithNotes(1000)) - empty) / 1000;
        // The longest notes that keep the batch under the limit: within one step of it.
        var length = (int)((RecipeBatchLimit.MaxBatchBytes - 1 - empty) / perChar);
        var recipes = WithNotes(length);
        var size = RecipeBatchLimit.SerializedBytes(recipes);
        Assert.InRange(size, RecipeBatchLimit.MaxBatchBytes - perChar, RecipeBatchLimit.MaxBatchBytes - 1);

        await repository.AddRangeAsync(userId, recipes, None);

        Assert.Equal(count, await repository.CountByUserAsync(userId, None));
    }
}
