using System.Net;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The Cosmos store of shared links translates its own failures: from each of its point operations,
/// opening a link included, a throttled or unavailable Cosmos DB leaves as the Application's
/// <see cref="RecipeStoreException"/> (a 429 or 503 to the caller), never as a plain 500.
/// Listing a user's records is a query, for which the SDK first reads the container's own
/// description; <see cref="FailingCosmosContainer"/> does not serve that, so it is not here.
/// </summary>
public sealed class CosmosRecipeShareStoreFailureTests
{
    private static readonly CancellationToken None = CancellationToken.None;
    private static readonly RecipeShare Share = new("u", "r-1", new string('0', 64), "2026-01-02T03:04:05.000Z");
    private static readonly ShareLookup Lookup = new(Share.TokenHash, Share.UserId, Share.RecipeId);

    private static readonly Dictionary<string, Func<IRecipeShareStore, Task>> Operations = new()
    {
        ["read record"] = store => store.GetAsync("u", "r-1", None),
        ["create record"] = store => store.TrySaveAsync(Share, null, None),
        ["replace record"] = store => store.TrySaveAsync(Share, "\"v1\"", None),
        ["delete record"] = store => store.TryDeleteAsync("u", "r-1", "\"v1\"", None),
        ["read lookup"] = store => store.GetLookupAsync(Share.TokenHash, None),
        ["add lookup"] = store => store.AddPendingLookupAsync(Lookup, None),
        ["confirm lookup"] = store => store.ConfirmLookupAsync(Lookup, None),
        ["delete lookup"] = store => store.DeleteLookupAsync(Share.TokenHash, None),
    };

    public static TheoryData<string> PointOperations => [.. Operations.Keys];

    [Theory]
    [MemberData(nameof(PointOperations))]
    public async Task A_throttled_store_is_translated_with_its_retry_hint(string operation)
    {
        using var cosmos = new FailingCosmosContainer(HttpStatusCode.TooManyRequests, TimeSpan.FromMilliseconds(1200));

        var error = await Assert.ThrowsAsync<RecipeStoreException>(
            () => Operations[operation](new CosmosRecipeShareStore(cosmos.Container)));

        Assert.Equal(RecipeStoreFailureKind.Throttled, error.Kind);
        Assert.Equal(TimeSpan.FromMilliseconds(1200), error.RetryAfter);
        Assert.True(cosmos.Requests > 0);
    }

    [Theory]
    [MemberData(nameof(PointOperations))]
    public async Task An_unavailable_store_is_translated(string operation)
    {
        using var cosmos = new FailingCosmosContainer(HttpStatusCode.ServiceUnavailable);

        var error = await Assert.ThrowsAsync<RecipeStoreException>(
            () => Operations[operation](new CosmosRecipeShareStore(cosmos.Container)));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.True(cosmos.Requests > 0);
    }
}
