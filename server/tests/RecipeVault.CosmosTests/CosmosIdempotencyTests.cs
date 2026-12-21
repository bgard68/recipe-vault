using System.Text.Json;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// Idempotency-Key support against a real Cosmos DB (the emulator): the key record as stored
/// (docType, ttl, no raw key), its conditional writes, create-only saves at derived ids, concurrent
/// repeats, resuming after a dead attempt, and that key records stay invisible to recipe routes.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosIdempotencyTests(CosmosEmulatorFixture fixture)
{
    private const string Key = "00000000-0000-4000-8000-000000000001";
    private static readonly CancellationToken None = CancellationToken.None;
    private static readonly RecipeInput Soup = new(Title: "Soup");

    private IdempotentRecipeService Service(TimeProvider? clock = null) =>
        new(fixture.Repository(clock), fixture.IdempotencyStore(), clock ?? TimeProvider.System);

    private static IdempotencyRecord PendingRecord(string userId, DateTimeOffset at, string hash = "hash") => new(
        IdempotencyKey.RecordId(userId, IdempotentOperation.Create, Key),
        userId,
        "create",
        hash,
        IdempotencyRecord.Pending,
        at,
        at);

    [Fact]
    public async Task A_keyed_create_stores_a_completed_record_with_docType_and_ttl_and_never_the_key()
    {
        var userId = TestRecipes.NewUserId("idem-record");

        var outcome = await Service().CreateAsync(userId, Key, Soup, None);

        var recordId = IdempotencyKey.RecordId(userId, IdempotentOperation.Create, Key);
        using var response = await fixture.Container.ReadItemStreamAsync(recordId, new PartitionKey(userId));
        Assert.True(response.IsSuccessStatusCode);
        using var reader = new StreamReader(response.Content);
        var raw = await reader.ReadToEndAsync();
        Assert.DoesNotContain(Key, raw);
        var root = JsonDocument.Parse(raw).RootElement;
        Assert.Equal("idempotency", root.GetProperty("docType").GetString());
        Assert.Equal((int)IdempotencyRecord.Retention.TotalSeconds, root.GetProperty("ttl").GetInt32());
        Assert.Equal(86400, root.GetProperty("ttl").GetInt32());
        Assert.Equal("completed", root.GetProperty("status").GetString());
        Assert.Equal(201, root.GetProperty("responseStatus").GetInt32());
        Assert.Equal([outcome.Result.Value!.Id], root.GetProperty("recipeIds").EnumerateArray().Select(e => e.GetString()));
    }

    [Fact]
    public async Task The_container_has_ttl_on_with_nothing_expiring_by_default()
    {
        var properties = (await fixture.Container.ReadContainerAsync()).Resource;

        Assert.Equal(-1, properties.DefaultTimeToLive);
    }

    [Fact]
    public async Task A_repeated_keyed_create_saves_once_at_the_derived_id()
    {
        var userId = TestRecipes.NewUserId("idem-repeat");
        var service = Service();

        var first = await service.CreateAsync(userId, Key, Soup, None);
        var repeat = await service.CreateAsync(userId, Key, Soup, None);

        var expectedId = IdempotencyKey.IdSequence(userId, IdempotentOperation.Create, Key, IdempotencyKey.RequestHash(Soup))();
        Assert.Equal(expectedId, first.Result.Value!.Id);
        Assert.True(repeat.Replayed);
        Assert.Equal(expectedId, repeat.Result.Value!.Id);
        Assert.Equal(first.Result.Version, repeat.Result.Version);
        Assert.Single((await fixture.Repository().ListVersionedByUserAsync(userId, None)).Recipes());
    }

    [Fact]
    public async Task Concurrent_repeats_of_one_keyed_create_save_exactly_one_recipe()
    {
        var userId = TestRecipes.NewUserId("idem-concurrent");
        var service = Service();

        var outcomes = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => service.CreateAsync(userId, Key, Soup, None)));

        Assert.Single((await fixture.Repository().ListVersionedByUserAsync(userId, None)).Recipes());
        Assert.All(outcomes, o => Assert.Contains(o.Result.Status, new[] { RecipeResultStatus.Ok, RecipeResultStatus.Conflict }));
        Assert.Contains(outcomes, o => o.Result.Status == RecipeResultStatus.Ok && !o.Replayed);
    }

    [Fact]
    public async Task Concurrent_record_creates_let_exactly_one_win()
    {
        var userId = TestRecipes.NewUserId("idem-race");
        var store = fixture.IdempotencyStore();
        var record = PendingRecord(userId, DateTimeOffset.UtcNow);

        var versions = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => store.TryCreateAsync(record, None)));

        Assert.Single(versions, v => v is not null);
    }

    [Fact]
    public async Task Replace_and_release_are_conditional_on_the_version()
    {
        var userId = TestRecipes.NewUserId("idem-cas");
        var store = fixture.IdempotencyStore();
        var record = PendingRecord(userId, DateTimeOffset.UtcNow);
        var version = (await store.TryCreateAsync(record, None))!;

        var replaced = await store.TryReplaceAsync(record with { Status = IdempotencyRecord.Completed }, version, None);
        var stale = await store.TryReplaceAsync(record, version, None);
        await store.ReleaseAsync(userId, record.Id, version, None); // stale: left alone

        Assert.NotNull(replaced);
        Assert.Null(stale);
        var read = (await store.GetAsync(userId, record.Id, None))!;
        Assert.Equal(IdempotencyRecord.Completed, read.Record.Status);
        Assert.Equal(replaced, read.Version);

        await store.ReleaseAsync(userId, record.Id, read.Version, None);
        Assert.Null(await store.GetAsync(userId, record.Id, None));
    }

    [Fact]
    public async Task A_dead_attempt_that_saved_its_recipe_is_resumed_without_a_copy()
    {
        var userId = TestRecipes.NewUserId("idem-resume");
        var clock = new FakeTimeProvider(DateTimeOffset.UtcNow);
        var hash = IdempotencyKey.RequestHash(Soup);
        var derivedId = IdempotencyKey.IdSequence(userId, IdempotentOperation.Create, Key, hash)();
        await fixture.Repository().UpsertAsync(TestRecipes.Make(userId, derivedId, title: "Soup"), None);
        await fixture.IdempotencyStore().TryCreateAsync(PendingRecord(userId, clock.GetUtcNow(), hash), None);

        var during = await Service(clock).CreateAsync(userId, Key, Soup, None);
        clock.Advance(IdempotencyRecord.InProgressTimeout + TimeSpan.FromSeconds(1));
        var after = await Service(clock).CreateAsync(userId, Key, Soup, None);

        Assert.Equal(RecipeResultStatus.Conflict, during.Result.Status);
        Assert.True(after.Replayed);
        Assert.Equal(derivedId, after.Result.Value!.Id);
        Assert.Single((await fixture.Repository().ListVersionedByUserAsync(userId, None)).Recipes());
        var record = (await fixture.IdempotencyStore().GetAsync(userId, IdempotencyKey.RecordId(userId, IdempotentOperation.Create, Key), None))!;
        Assert.Equal(IdempotencyRecord.Completed, record.Record.Status);
    }

    [Fact]
    public async Task A_repeated_keyed_import_saves_once()
    {
        var userId = TestRecipes.NewUserId("idem-import");
        RecipeInput?[] inputs = [Soup, new RecipeInput(Title: "Stew")];
        var service = Service();

        var first = await service.ImportAsync(userId, Key, inputs, None);
        var repeat = await service.ImportAsync(userId, Key, inputs, None);

        Assert.True(repeat.Replayed);
        Assert.Equal(first.Result.Value!.Select(r => r.Id), repeat.Result.Value!.Select(r => r.Id));
        Assert.Equal(2, (await fixture.Repository().ListVersionedByUserAsync(userId, None)).Recipes().Count);
    }

    [Fact]
    public async Task Add_range_if_absent_returns_etags_and_writes_nothing_when_an_id_is_taken()
    {
        var userId = TestRecipes.NewUserId("idem-absent");
        var repository = fixture.Repository();

        var first = await repository.AddRangeIfAbsentAsync(userId, [TestRecipes.Make(userId, "r-1")], None);
        var conflicting = await repository.AddRangeIfAbsentAsync(
            userId,
            [TestRecipes.Make(userId, "r-2"), TestRecipes.Make(userId, "r-1")],
            None);

        var saved = Assert.Single(first!);
        Assert.Equal((await repository.GetForUpdateAsync(userId, "r-1", None))!.Version, saved.Version);
        Assert.Null(conflicting);
        Assert.Equal(["r-1"], (await repository.ListVersionedByUserAsync(userId, None)).Recipes().Select(r => r.Id));
    }

    [Fact]
    public async Task Get_many_keeps_the_given_order_and_leaves_out_missing_and_reserved_ids()
    {
        var userId = TestRecipes.NewUserId("idem-many");
        var repository = fixture.Repository();
        await repository.UpsertAsync(TestRecipes.Make(userId, "a"), None);
        await repository.UpsertAsync(TestRecipes.Make(userId, "b"), None);
        var record = PendingRecord(userId, DateTimeOffset.UtcNow);
        await fixture.IdempotencyStore().TryCreateAsync(record, None);

        var found = await repository.GetManyAsync(userId, ["b", "missing", record.Id, "a"], None);

        Assert.Equal(["b", "a"], found.Select(r => r.Recipe.Id));
    }

    [Fact]
    public async Task Key_records_are_invisible_to_every_recipe_operation()
    {
        var userId = TestRecipes.NewUserId("idem-hidden");
        var repository = fixture.Repository();
        await Service().CreateAsync(userId, Key, Soup, None);
        var recordId = IdempotencyKey.RecordId(userId, IdempotentOperation.Create, Key);

        var listed = (await repository.ListVersionedByUserAsync(userId, None)).Recipes();

        Assert.Single(listed);
        Assert.DoesNotContain(listed, r => r.Id.StartsWith(IdempotencyKey.RecordIdPrefix, StringComparison.Ordinal));
        Assert.Null(await repository.GetByIdAsync(userId, recordId, None));
        Assert.Null(await repository.GetForUpdateAsync(userId, recordId, None));
        Assert.Equal(ReplaceStatus.NotFound, (await repository.ReplaceAsync(TestRecipes.Make(userId, recordId), "\"any\"", None)).Status);
        Assert.False(await repository.DeleteAsync(userId, recordId, None));
        Assert.Equal(DeleteStatus.NotFound, await repository.DeleteIfMatchAsync(userId, recordId, "\"any\"", None));
        await Assert.ThrowsAsync<ArgumentException>(() => repository.UpsertAsync(TestRecipes.Make(userId, recordId), None));
        Assert.NotNull(await fixture.IdempotencyStore().GetAsync(userId, recordId, None));
    }
}
