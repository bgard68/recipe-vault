using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using Xunit;
using Xunit.Abstractions;

namespace RecipeVault.CosmosTests;

/// <summary>
/// The total size of a user's recipes in Cosmos DB (<see cref="IRecipeRepository.HoldsMoreThanAsync"/>):
/// what counts towards it, that a save without a large recipe never asks for it, and what asking
/// costs in request units (written to the test output, as <see cref="CosmosCountChargeTests"/> does).
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosStorageLimitTests(CosmosEmulatorFixture fixture, ITestOutputHelper output)
{
    private static readonly CancellationToken None = CancellationToken.None;
    private static readonly HashSet<string> Nothing = [];

    [Fact]
    public async Task Only_the_users_own_recipes_count_and_not_the_ids_left_out()
    {
        IRecipeRepository repository = new CosmosFailureTranslatingRecipeRepository(fixture.Repository());
        var userId = TestRecipes.NewUserId("size");
        var other = TestRecipes.NewUserId("size-other");
        var a = TestRecipes.Make(userId, "a");
        var b = TestRecipes.Make(userId, "b") with { Notes = "Crème brûlée" };
        await repository.AddRangeAsync(userId, [a, b], None);
        await repository.UpsertAsync(TestRecipes.Make(other, "c"), None);

        // Records that share the user's partition and are not recipes.
        await repository.SeedSamplesOnceAsync(userId, [], None);
        Assert.NotNull(await fixture.IdempotencyStore().TryCreateAsync(
            new IdempotencyRecord(
                IdempotencyKey.RecordId(userId, IdempotentOperation.Create, "size-key-000000001"),
                userId,
                "create",
                "hash",
                IdempotencyRecord.Pending,
                DateTimeOffset.UtcNow,
                DateTimeOffset.UtcNow),
            None));

        var both = RecipeStorageLimit.SizeOf(a) + RecipeStorageLimit.SizeOf(b);
        Assert.False(await repository.HoldsMoreThanAsync(userId, both, Nothing, None));
        Assert.True(await repository.HoldsMoreThanAsync(userId, both - 1, Nothing, None));
        Assert.False(await repository.HoldsMoreThanAsync(userId, RecipeStorageLimit.SizeOf(b), new HashSet<string> { "a" }, None));
    }

    /// <summary>
    /// 500 ordinary recipes. An ordinary create sends the count and the write and nothing more. The
    /// bound on adding up only catches another order of magnitude, as for the count: it reads every
    /// document, so it costs about what one full list does.
    /// </summary>
    [Fact]
    public async Task Only_a_large_save_pays_for_adding_up()
    {
        var userId = TestRecipes.NewUserId("size-ru");
        var filler = fixture.Repository();
        for (var batch = 0; batch < 20; batch++)
        {
            await filler.AddRangeAsync(userId, Enumerable.Range(0, 25).Select(i => TestRecipes.Make(userId, $"r-{batch}-{i}")).ToList(), None);
        }

        var recorder = new RequestChargeRecorder();
        var measured = fixture.RepositoryWith(recorder);
        await measured.CountByUserAsync(userId, None);
        var count = (recorder.Requests, recorder.Charge);

        recorder.Reset();
        Assert.False(await RecipeStorageLimit.WouldExceedAsync(measured, userId, [TestRecipes.Make(userId, "small")], None));
        Assert.Equal(0, recorder.Requests);

        recorder.Reset();
        await measured.ListVersionedByUserAsync(userId, None);
        var list = recorder.Charge;

        recorder.Reset();
        var large = TestRecipes.Make(userId, "large") with { Notes = new string('n', 50_000) };
        Assert.False(await RecipeStorageLimit.WouldExceedAsync(measured, userId, [large], None));
        output.WriteLine(
            $"SIZE RU at 500 recipes: {recorder.Charge:0.00} RU over {recorder.Requests} request(s); the list {list:0.00} RU, the count {count.Charge:0.00} RU (emulator, {DateTime.UtcNow:yyyy-MM-dd})");
        Assert.InRange(recorder.Charge, double.Epsilon, 500);
    }
}
