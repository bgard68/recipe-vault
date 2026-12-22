using System.Net;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The Cosmos store of the meal plan and the shopping list translates its own failures: from every
/// one of its operations a throttled or unavailable Cosmos DB leaves as the Application's
/// <see cref="RecipeStoreException"/> (a 429 or 503 to the client), never as a plain 500.
/// </summary>
public sealed class CosmosUserDocumentStoreFailureTests
{
    private const string Kind = "shopping-list";

    private static readonly CancellationToken None = CancellationToken.None;

    private static readonly Dictionary<string, Func<IUserDocumentStore, Task>> Operations = new()
    {
        ["read"] = store => store.GetAsync<ShoppingList>("u", Kind, None),
        ["create"] = store => store.TryCreateAsync("u", Kind, ShoppingList.Empty, None),
        ["replace"] = store => store.TryReplaceAsync("u", Kind, ShoppingList.Empty, "\"v1\"", None),
        ["delete"] = store => store.DeleteAsync("u", Kind, None),
    };

    public static TheoryData<string> EveryOperation => [.. Operations.Keys];

    [Theory]
    [MemberData(nameof(EveryOperation))]
    public async Task A_throttled_store_is_translated_with_its_retry_hint(string operation)
    {
        using var cosmos = new FailingCosmosContainer(HttpStatusCode.TooManyRequests, TimeSpan.FromMilliseconds(1200));

        var error = await Assert.ThrowsAsync<RecipeStoreException>(
            () => Operations[operation](new CosmosUserDocumentStore(cosmos.Container)));

        Assert.Equal(RecipeStoreFailureKind.Throttled, error.Kind);
        Assert.Equal(TimeSpan.FromMilliseconds(1200), error.RetryAfter);
        Assert.IsType<CosmosException>(error.InnerException);
        Assert.Equal(1, cosmos.Requests);
    }

    [Theory]
    [MemberData(nameof(EveryOperation))]
    public async Task An_unavailable_store_is_translated(string operation)
    {
        using var cosmos = new FailingCosmosContainer(HttpStatusCode.ServiceUnavailable);

        var error = await Assert.ThrowsAsync<RecipeStoreException>(
            () => Operations[operation](new CosmosUserDocumentStore(cosmos.Container)));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.Equal(1, cosmos.Requests);
    }

    /// <summary>Only the store's state is translated: a refusal is a fault to be seen, not a "try again".</summary>
    [Theory]
    [MemberData(nameof(EveryOperation))]
    public async Task Any_other_failure_stays_the_exception_it_was(string operation)
    {
        using var cosmos = new FailingCosmosContainer(HttpStatusCode.Forbidden);

        var error = await Assert.ThrowsAsync<CosmosException>(
            () => Operations[operation](new CosmosUserDocumentStore(cosmos.Container)));

        Assert.Equal(HttpStatusCode.Forbidden, error.StatusCode);
    }
}
