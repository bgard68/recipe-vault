using System.Text.Json.Nodes;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;
using static RecipeVault.Tests.StoredDocumentFixtures;

namespace RecipeVault.UnitTests;

/// <summary>
/// A save reads the document first, for the fields only a newer version of the app knows. When that
/// read runs into <see cref="CosmosCallLimit"/>, the save ends as unavailable and nothing is written,
/// also when the answer comes after all; sent again, it is saved with those fields.
/// </summary>
public sealed class UnknownFieldsPastTheLimitTests : IDisposable
{
    private const string User = "u";
    private const string List = "shopping-list";
    private static readonly CancellationToken None = CancellationToken.None;
    private static readonly TimeSpan Soon = TimeSpan.FromSeconds(30);

    private readonly FakeTimeProvider _clock = new();
    private readonly InProcessCosmosDatabase _database = new();

    public void Dispose() => _database.Dispose();

    /// <summary>Runs <paramref name="save"/> with its read answered only after the limit, and gives every method the database saw.</summary>
    private async Task<List<HttpMethod>> WithTheReadTooLate(Func<Task> save)
    {
        var seen = new List<HttpMethod>();
        var reached = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var answer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _database.BeforeAnswer = method =>
        {
            seen.Add(method);
            reached.TrySetResult();
            return answer.Task;
        };

        var saving = save();
        await reached.Task.WaitAsync(Soon);
        _clock.Advance(CosmosCallLimit.MaxTime);
        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => saving.WaitAsync(Soon));
        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.IsType<TimeoutException>(error.InnerException);

        answer.SetResult();
        return seen;
    }

    [Fact]
    public async Task A_recipe_is_not_written_and_a_repeat_keeps_its_unknown_fields()
    {
        _database.Put(NewerRecipe(User, "r-1"));
        var store = new CosmosRecipeRepository(_database.Container, _clock);
        var read = (await store.GetForUpdateAsync(User, "r-1", None))!;
        var edited = read.Recipe with { Title = "Better toast" };

        // Guarded as CosmosFailureTranslatingRecipeRepository does it, keeping hold of the dropped call.
        Task<ReplaceOutcome>? dropped = null;
        var seen = await WithTheReadTooLate(() => CosmosStoreFailures.GuardAsync(
            token => dropped = store.ReplaceAsync(edited, read.Version, token), _clock, None));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => dropped!.WaitAsync(Soon));
        Assert.Equal([HttpMethod.Get], seen);
        Assert.True(SameJson(NewerRecipe(User, "r-1"), _database.Find(User, "r-1")));

        var again = await new CosmosFailureTranslatingRecipeRepository(store, _clock).ReplaceAsync(edited, read.Version, None);

        Assert.Equal(ReplaceStatus.Replaced, again.Status);
        var stored = _database.Find(User, "r-1")!;
        Assert.Equal("Better toast", (string)stored["title"]!);
        Assert.True(SameJson(NewerValue(), stored[Extra]), stored.ToJsonString());
    }

    [Fact]
    public async Task A_shopping_list_is_not_written_and_a_repeat_keeps_its_unknown_fields()
    {
        JsonObject newer = CosmosDocuments.UserDocument(User, List, NewerList());
        _database.Put(newer);
        var store = new CosmosUserDocumentStore(_database.Container, _clock);
        var read = (await store.GetAsync<ShoppingList>(User, List, None))!;

        await WithTheReadTooLate(() => store.TryReplaceAsync(User, List, read.Document, read.Version, None));
        Assert.True(SameJson(newer, _database.Find(User, "userdoc-" + List)));

        // With the version read before: a write by the dropped call would have changed it.
        Assert.NotNull(await store.TryReplaceAsync(User, List, read.Document, read.Version, None));
        var stored = _database.Find(User, "userdoc-" + List)!;
        Assert.Equal("around", (string)stored[Extra]!);
        Assert.True(SameJson(NewerValue(), stored["content"]![Extra]), stored.ToJsonString());
    }
}
