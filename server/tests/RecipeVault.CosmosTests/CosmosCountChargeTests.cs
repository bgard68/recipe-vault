using RecipeVault.Application.Recipes;
using Xunit;
using Xunit.Abstractions;

namespace RecipeVault.CosmosTests;

/// <summary>
/// What the per-user count (<see cref="IRecipeRepository.CountByUserAsync"/>, run before every
/// create and import for the 1,000-recipe cap) costs in request units, measured through the
/// repository's own query at 0, 100 and 1,000 recipes. The figures are written to the test output
/// (kept in the batch's .trx) and recorded in docs/ARCHITECTURE.md. Emulator figures only: the
/// emulator's charges approximate the service's, they are not the service's.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosCountChargeTests(CosmosEmulatorFixture fixture, ITestOutputHelper output)
{
    private static readonly CancellationToken None = CancellationToken.None;

    /// <summary>
    /// Generous on purpose: the emulator's figures vary between runs and versions, so this does not
    /// pin a number. It catches the count turning into something of another order, such as a
    /// cross-partition fan-out or a read of every document: at 100 RU, a write at the cap would
    /// spend a tenth of the free tier's 1,000 RU/s on the count alone.
    /// </summary>
    private const double MaxCountCharge = 100;

    /// <summary>
    /// Small batches, well under the 100-operation batches the emulator sometimes cuts off
    /// (see <see cref="EmulatorLargeBatch"/>).
    /// </summary>
    private const int FillBatchSize = 25;

    [Fact]
    public async Task The_per_user_count_costs_a_small_bounded_charge_up_to_the_cap()
    {
        var userId = TestRecipes.NewUserId("count-ru");
        var filler = fixture.Repository();
        var recorder = new RequestChargeRecorder();
        var measured = fixture.RepositoryWith(recorder);

        var recipes = 0;
        foreach (var target in new[] { 0, 100, RecipeService.MaxRecipesPerUser })
        {
            await FillToAsync(filler, userId, recipes, target);
            recipes = target;

            recorder.Reset();
            var count = await measured.CountByUserAsync(userId, None);

            Assert.Equal(target, count);
            Assert.True(recorder.Requests >= 1, "The charge recorder saw no request: the measurement did not happen.");
            output.WriteLine(
                $"COUNT RU at {target} recipes: {recorder.Charge:0.00} RU over {recorder.Requests} request(s) (emulator, {DateTime.UtcNow:yyyy-MM-dd})");
            Assert.InRange(recorder.Charge, double.Epsilon, MaxCountCharge);
        }
    }

    private static async Task FillToAsync(IRecipeRepository repository, string userId, int from, int to)
    {
        for (var start = from; start < to; start += FillBatchSize)
        {
            var batch = Enumerable.Range(start, Math.Min(FillBatchSize, to - start))
                .Select(i => TestRecipes.Make(userId, $"r-{i:D4}"))
                .ToList();
            await repository.AddRangeAsync(userId, batch, None);
        }
    }
}
