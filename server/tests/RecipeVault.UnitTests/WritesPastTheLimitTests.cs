using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// A write that is stored although its answer did not come within <see cref="CosmosCallLimit"/>: the
/// request ends as unavailable, the web app sends it again, and nothing is saved twice or lost.
/// </summary>
public sealed class WritesPastTheLimitTests
{
    private const string User = "u";
    private static readonly CancellationToken None = CancellationToken.None;
    private static readonly TimeSpan Soon = TimeSpan.FromSeconds(30);

    private readonly FakeTimeProvider _clock = new(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero));
    private readonly InMemoryRecipeRepository _stored = new();

    /// <summary>Runs the request with the answer to <paramref name="write"/> lost, and then once more with every answer.</summary>
    private async Task<T> SentAgain<T>(string write, Func<IRecipeRepository, Task<T>> request)
    {
        var (store, calls) = UnansweredCalls.Of<IRecipeRepository>(_stored, write);
        var boundary = new CosmosFailureTranslatingRecipeRepository(store, _clock);
        var first = request(boundary);
        await calls.Reached;
        _clock.Advance(CosmosCallLimit.MaxTime);
        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => first.WaitAsync(Soon));
        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);

        calls.Unanswered.Clear();
        return await request(boundary).WaitAsync(Soon);
    }

    private RecipeService Service(IRecipeRepository store) => new(store, new TestSampleRecipes(), _clock);

    private async Task<string> VersionOf(string id) => (await _stored.GetForUpdateAsync(User, id, None))!.Version;

    [Fact]
    public async Task A_keyed_import_is_replayed_and_saved_once()
    {
        var keys = new InMemoryIdempotencyStore();
        RecipeInput[] inputs = [new(Title: "Soup"), new(Title: "Bread")];

        var again = await SentAgain(
            nameof(IRecipeRepository.AddRangeIfAbsentAsync),
            store => new IdempotentRecipeService(store, keys, _clock).ImportAsync(User, "key-0123456789abcdef", inputs, None));

        Assert.True(again.Replayed);
        Assert.Equal(2, again.Result.Value!.Count);
        Assert.Equal(2, _stored.All.Count);
        Assert.Equal(IdempotencyRecord.Completed, Assert.Single(keys.All).Status);
    }

    /// <summary>The web app then compares the stored recipe with what it sent (retriedConflict.ts).</summary>
    [Fact]
    public async Task An_update_with_a_version_is_refused_with_the_version_it_saved()
    {
        _stored.Add(InMemoryRecipeRepository.Sample(User, "r-1"));
        var read = await VersionOf("r-1");

        var again = await SentAgain(
            nameof(IRecipeRepository.ReplaceAsync),
            store => Service(store).UpdateIfMatchAsync(User, "r-1", new RecipeInput(Title: "New"), read, None));

        Assert.Equal(RecipeResultStatus.PreconditionFailed, again.Status);
        Assert.Equal(await VersionOf("r-1"), again.Version);
        Assert.Equal("New", Assert.Single(_stored.All).Title);
    }

    /// <summary>A 404 after a 503 counts as this app's own delete (mayHaveReachedEndpoint in retryPolicy.ts).</summary>
    [Fact]
    public async Task A_delete_finds_the_recipe_gone()
    {
        _stored.Add(InMemoryRecipeRepository.Sample(User, "r-1"));
        var read = await VersionOf("r-1");

        var again = await SentAgain(
            nameof(IRecipeRepository.DeleteIfMatchAsync),
            store => Service(store).DeleteIfMatchAsync(User, "r-1", read, None));

        Assert.Equal(RecipeResultStatus.NotFound, again.Status);
        Assert.Empty(_stored.All);
    }
}
