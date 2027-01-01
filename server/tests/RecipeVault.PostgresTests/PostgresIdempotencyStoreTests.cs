using System.Text.Json;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>PostgreSQL for the recipes and for the key records, against <see cref="PagingAndErasureContract"/>.</summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresIdempotencyErasureContractTests(PostgresFixture fixture) : PagingAndErasureContract
{
    private readonly PostgresIdempotencyStore _keys = new(fixture.Database);

    protected override IRecipeRepository Store { get; } = new PostgresRecipeRepository(fixture.Database, TimeProvider.System);

    protected override IRecipePageReader Pages { get; } = new PostgresRecipePages(fixture.Database);

    protected override IRecipeEraser RecipeEraser { get; } = new PostgresRecipeEraser(fixture.Database);

    protected override IIdempotencyStore KeyStore => _keys;

    protected override IIdempotencyEraser KeyEraser => _keys;

    protected override bool PagesCanBeShort => true;
}

/// <summary>
/// Idempotency-Key records: as stored, conditional, expiring, and with two attempts at once. There is no shared
/// contract for the port; these are the tests of the Cosmos DB store and of the local file's.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresIdempotencyStoreTests
{
    private const string Key = "00000000-0000-4000-8000-000000000001";

    private static readonly CancellationToken None = CancellationToken.None;
    private static readonly RecipeInput Soup = new(Title: "Soup");

    private readonly PostgresFixture _fixture;
    private readonly FakeTimeProvider _clock = new(new DateTimeOffset(2026, 12, 31, 10, 0, 0, TimeSpan.Zero));
    private readonly PostgresRecipeRepository _recipes;
    private readonly PostgresIdempotencyStore _keys;
    private readonly IdempotentRecipeService _service;

    public PostgresIdempotencyStoreTests(PostgresFixture fixture)
    {
        _fixture = fixture;
        var database = new PostgresDatabase(fixture.Source, _clock);
        _recipes = new PostgresRecipeRepository(database, _clock);
        _keys = new PostgresIdempotencyStore(database);
        _service = new IdempotentRecipeService(_recipes, _keys, _clock);
    }

    private static string RecordId(string userId, string key = Key) => IdempotencyKey.RecordId(userId, IdempotentOperation.Create, key);

    private IdempotencyRecord Pending(string userId, string hash = "hash") =>
        new(RecordId(userId), userId, "create", hash, IdempotencyRecord.Pending, _clock.GetUtcNow(), _clock.GetUtcNow());

    private static IdempotencyRecord Completed(IdempotencyRecord record) =>
        record with { Status = IdempotencyRecord.Completed, ResponseStatus = 201, RecipeIds = ["r-1", "r-2"] };

    [Fact]
    public async Task A_keyed_create_stores_a_completed_record_in_the_known_form_and_never_the_key()
    {
        var user = TestRecipes.NewUserId("idem-record");

        var outcome = await _service.CreateAsync(user, Key, Soup, None);

        var body = await _fixture.AdminValueAsync<string>(
            "SELECT body FROM recipevault.documents WHERE partition = $1 AND doc_type = 'idempotency'", user);
        Assert.DoesNotContain(Key, body, StringComparison.Ordinal);
        var root = JsonDocument.Parse(body).RootElement;
        Assert.Equal(
            ["id", "userId", "docType", "ttl", "operation", "requestHash", "status", "createdAt", "updatedAt", "responseStatus", "recipeIds"],
            root.EnumerateObject().Select(p => p.Name));
        Assert.Equal((RecordId(user), user, "idempotency"), (Text("id"), Text("userId"), Text("docType")));
        Assert.Equal((86_400, "completed", 201), (root.GetProperty("ttl").GetInt32(), Text("status"), root.GetProperty("responseStatus").GetInt32()));
        Assert.Equal([outcome.Result.Value!.Id], root.GetProperty("recipeIds").EnumerateArray().Select(e => e.GetString()));
        Assert.Equal(
            new DateTime(2027, 1, 1, 10, 0, 0, DateTimeKind.Utc),
            await _fixture.AdminValueAsync<DateTime>("SELECT expires_at FROM recipevault.documents WHERE partition = $1 AND id = $2", user, RecordId(user)));

        string? Text(string name) => root.GetProperty(name).GetString();
    }

    [Fact]
    public async Task A_record_is_created_once_and_reads_back_with_its_version()
    {
        var user = TestRecipes.NewUserId("idem-once");

        var version = await _keys.TryCreateAsync(Pending(user), None);

        Assert.NotNull(version);
        Assert.Null(await _keys.TryCreateAsync(Pending(user, "another"), None));
        Assert.Equal(new VersionedIdempotencyRecord(Pending(user), version), await _keys.GetAsync(user, RecordId(user), None));
    }

    [Fact]
    public async Task Replace_and_release_are_conditional_on_the_version()
    {
        var user = TestRecipes.NewUserId("idem-cas");
        var first = (await _keys.TryCreateAsync(Pending(user), None))!;

        var second = await _keys.TryReplaceAsync(Completed(Pending(user)), first, None);

        Assert.NotNull(second);
        Assert.NotEqual(first, second);
        Assert.Null(await _keys.TryReplaceAsync(Pending(user), first, None));
        await _keys.ReleaseAsync(user, RecordId(user), first, None);
        var read = (await _keys.GetAsync(user, RecordId(user), None))!;
        Assert.Equal(second, read.Version);
        Assert.Equal((IdempotencyRecord.Completed, 201), (read.Record.Status, read.Record.ResponseStatus));
        Assert.Equal(["r-1", "r-2"], read.Record.RecipeIds);

        await _keys.ReleaseAsync(user, RecordId(user), second, None);
        await _keys.ReleaseAsync(user, RecordId(user), second, None);

        Assert.Null(await _keys.GetAsync(user, RecordId(user), None));
        Assert.Null(await _keys.TryReplaceAsync(Pending(user), second, None));
        Assert.Equal(0, await _fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task A_record_ends_24_hours_after_its_last_write_and_then_does_not_hold_the_key()
    {
        var user = TestRecipes.NewUserId("idem-expired");
        var first = (await _keys.TryCreateAsync(Pending(user), None))!;
        _clock.Advance(TimeSpan.FromHours(23));
        var second = (await _keys.TryReplaceAsync(Completed(Pending(user)), first, None))!;
        _clock.Advance(TimeSpan.FromHours(24) - TimeSpan.FromMilliseconds(1));
        Assert.NotNull(await _keys.GetAsync(user, RecordId(user), None));
        Assert.Null(await _keys.TryCreateAsync(Pending(user), None));
        _clock.Advance(TimeSpan.FromMilliseconds(1));

        Assert.Null(await _keys.GetAsync(user, RecordId(user), None));
        Assert.Null(await _keys.TryReplaceAsync(Pending(user), second, None));
        Assert.Equal(0, await _keys.DeleteAllRecordsAsync(TestRecipes.NewUserId("nobody"), None));
        Assert.NotNull(await _keys.TryCreateAsync(Pending(user, "new"), None));
        Assert.Equal("new", (await _keys.GetAsync(user, RecordId(user), None))!.Record.RequestHash);
        Assert.Equal(1, await _fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task Erasing_counts_those_that_were_still_there_and_takes_the_expired_ones_too()
    {
        var user = TestRecipes.NewUserId("idem-erase");
        await _recipes.UpsertAsync(TestRecipes.Make(user, "r-1"), None);
        await _keys.TryCreateAsync(Pending(user) with { Id = RecordId(user, Key + "-old") }, None);
        _clock.Advance(TimeSpan.FromHours(25));
        await _keys.TryCreateAsync(Pending(user), None);

        Assert.Equal(1, await _keys.DeleteAllRecordsAsync(user, None));

        Assert.Equal(1, await _fixture.RowsOfAsync(user));
        Assert.NotNull(await _recipes.GetForUpdateAsync(user, "r-1", None));
    }

    [Fact]
    public async Task An_id_that_is_no_key_record_is_refused()
    {
        var user = TestRecipes.NewUserId("idem-id");
        var saved = await _recipes.UpsertAsync(TestRecipes.Make(user, "r-1"), None);
        var record = Pending(user) with { Id = "r-1" };

        await Assert.ThrowsAsync<ArgumentException>(() => _keys.TryCreateAsync(record, None));
        await Assert.ThrowsAsync<ArgumentException>(() => _keys.TryReplaceAsync(record, saved.Version, None));
        await Assert.ThrowsAsync<ArgumentException>(() => _keys.GetAsync(user, "r-1", None));
        await Assert.ThrowsAsync<ArgumentException>(() => _keys.ReleaseAsync(user, "r-1", saved.Version, None));

        Assert.Equal(saved.Version, (await _recipes.GetForUpdateAsync(user, "r-1", None))!.Version);
    }

    /// <summary>The second attempt waits for the first one's commit. If that never comes, the key is free.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_create_behind_another_one_loses_only_if_that_is_stored(bool commits)
    {
        var user = TestRecipes.NewUserId("idem-race");
        await using var holder = await Holder.StartAsync(_fixture);
        await holder.InsertAsync(user, RecordId(user), "idempotency");

        var create = Task.Run(() => _keys.TryCreateAsync(Pending(user), None));
        await _fixture.UntilBlockedAsync();
        await (commits ? holder.CommitAsync() : holder.DisposeAsync().AsTask());

        Assert.Equal(commits, await create is null);
        Assert.Equal(1, await _fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task Of_two_that_take_over_one_expired_record_one_wins()
    {
        var user = TestRecipes.NewUserId("idem-take");
        await _keys.TryCreateAsync(Pending(user), None);
        _clock.Advance(TimeSpan.FromHours(25));
        await using var holder = await Holder.StartAsync(_fixture);
        await holder.RunAsync("UPDATE recipevault.documents SET updated_at = now() WHERE partition = $1", user);
        var creates = new[] { Task.Run(() => _keys.TryCreateAsync(Pending(user), None)), Task.Run(() => _keys.TryCreateAsync(Pending(user), None)) };
        await _fixture.UntilBlockedAsync(2);
        await holder.CommitAsync();

        Assert.Single(await Task.WhenAll(creates), version => version is not null);
    }

    [Theory]
    [InlineData("replace")]
    [InlineData("release")]
    public async Task A_replace_or_release_behind_a_take_over_leaves_the_new_owners_record(string call)
    {
        var user = TestRecipes.NewUserId("idem-behind");
        var version = (await _keys.TryCreateAsync(Pending(user), None))!;
        await using var holder = await Holder.StartAsync(_fixture);
        await holder.ChangeAsync(user, RecordId(user));

        await _fixture.BehindAsync(holder, async () =>
        {
            if (call == "replace")
            {
                Assert.Null(await _keys.TryReplaceAsync(Completed(Pending(user)), version, None));
            }
            else
            {
                await _keys.ReleaseAsync(user, RecordId(user), version, None);
            }

            return true;
        });

        var read = (await _keys.GetAsync(user, RecordId(user), None))!;
        Assert.Equal(("\"theirs\"", IdempotencyRecord.Pending), (read.Version, read.Record.Status));
    }

    [Fact]
    public async Task A_repeat_gets_the_first_answer_and_another_body_is_refused()
    {
        var user = TestRecipes.NewUserId("idem-repeat");

        var first = await _service.CreateAsync(user, Key, Soup, None);
        var repeat = await _service.CreateAsync(user, Key, Soup, None);
        var other = await _service.CreateAsync(user, Key, new RecipeInput(Title: "Stew"), None);

        Assert.Equal((false, true), (first.Replayed, repeat.Replayed));
        Assert.Equal((first.Result.Value!.Id, first.Result.Version), (repeat.Result.Value!.Id, repeat.Result.Version));
        Assert.NotEqual(RecipeResultStatus.Ok, other.Result.Status);
        Assert.Equal(1, await _recipes.CountByUserAsync(user, None));
    }

    [Fact]
    public async Task A_repeat_while_the_first_runs_is_told_so_and_after_a_minute_finishes_its_work_without_a_copy()
    {
        var user = TestRecipes.NewUserId("idem-dead");
        var hash = IdempotencyKey.RequestHash(Soup);
        var id = IdempotencyKey.IdSequence(user, IdempotentOperation.Create, Key, hash)();
        await _keys.TryCreateAsync(Pending(user, hash), None);
        await _recipes.AddRangeIfAbsentAsync(user, [TestRecipes.Make(user, id, "Soup")], None);

        Assert.Equal(RecipeResultStatus.Conflict, (await _service.CreateAsync(user, Key, Soup, None)).Result.Status);
        _clock.Advance(IdempotencyRecord.InProgressTimeout);
        var resumed = await _service.CreateAsync(user, Key, Soup, None);

        Assert.Equal((RecipeResultStatus.Ok, id), (resumed.Result.Status, resumed.Result.Value!.Id));
        Assert.Equal(1, await _recipes.CountByUserAsync(user, None));
        Assert.True((await _keys.GetAsync(user, RecordId(user), None))!.Record.IsCompleted);
    }

    [Fact]
    public async Task Repeats_at_once_save_exactly_one_recipe()
    {
        var user = TestRecipes.NewUserId("idem-many");

        var outcomes = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(() => _service.CreateAsync(user, Key, Soup, None))));

        Assert.Equal(1, await _recipes.CountByUserAsync(user, None));
        Assert.All(outcomes, o => Assert.Contains(o.Result.Status, new[] { RecipeResultStatus.Ok, RecipeResultStatus.Conflict }));
        Assert.Single(outcomes, o => o.Result.Status == RecipeResultStatus.Ok && !o.Replayed);
    }

    [Fact]
    public async Task A_cancelled_call_writes_nothing()
    {
        var user = TestRecipes.NewUserId("idem-cancel");
        var cancelled = new CancellationToken(canceled: true);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => _keys.TryCreateAsync(Pending(user), cancelled));

        Assert.Equal(0, await _fixture.RowsOfAsync(user));
    }

    /// <summary>With the other user's own record id and version, which no request could know.</summary>
    [Fact]
    public async Task No_method_reaches_another_users_records()
    {
        var victim = TestRecipes.NewUserId("victim");
        var version = (await _keys.TryCreateAsync(Pending(victim), None))!;
        var id = RecordId(victim);
        var me = TestRecipes.NewUserId("me");
        var mine = Pending(me) with { Id = id };

        await PostgresSharedStoreSteps.AssertEveryMethodLeavesAsync<IIdempotencyStore>(
            () => _fixture.EverythingOfAsync(victim),
            (nameof(IIdempotencyStore.GetAsync), async () => Assert.Null(await _keys.GetAsync(me, id, None))),
            (nameof(IIdempotencyStore.TryReplaceAsync), async () => Assert.Null(await _keys.TryReplaceAsync(mine, version, None))),
            (nameof(IIdempotencyStore.ReleaseAsync), () => _keys.ReleaseAsync(me, id, version, None)),
            (nameof(IIdempotencyStore.TryCreateAsync), async () => Assert.NotNull(await _keys.TryCreateAsync(mine, None))));
        await PostgresSharedStoreSteps.AssertEveryMethodLeavesAsync<IIdempotencyEraser>(
            () => _fixture.EverythingOfAsync(victim),
            (nameof(IIdempotencyEraser.DeleteAllRecordsAsync), async () => Assert.Equal(1, await _keys.DeleteAllRecordsAsync(me, None))));

        Assert.Equal(0, await _fixture.RowsOfAsync(me));
    }
}
