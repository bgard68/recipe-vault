using Microsoft.Azure.Cosmos;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>The API's <see cref="CosmosClientOptions"/>, in one place so a test can pin them.</summary>
public static class CosmosClientOptionsFactory
{
    /// <summary>How many times the SDK itself retries a throttled (429) request before giving up.</summary>
    public const int MaxRetryAttemptsOnRateLimitedRequests = 1;

    /// <summary>The longest the SDK waits, across those retries, before surfacing the 429.</summary>
    public static readonly TimeSpan MaxRetryWaitTimeOnRateLimitedRequests = TimeSpan.FromSeconds(5);

    public static CosmosClientOptions Create() => new()
    {
        ApplicationName = "RecipeVault",
        UseSystemTextJsonSerializerWithOptions = RecipeJson.Options,

        // The SDK defaults (9 retries, up to 30 s) would hold the request -- and one of the few
        // workers on the small App Service plan -- for half a minute while the store is throttled,
        // past the point where the browser has given up. One quick retry absorbs a momentary
        // spike; after that the 429 surfaces at once, and StoreFailure answers the client with
        // its own 429 and the store's Retry-After, so the client backs off instead of the server.
        MaxRetryAttemptsOnRateLimitedRequests = MaxRetryAttemptsOnRateLimitedRequests,
        MaxRetryWaitTimeOnRateLimitedRequests = MaxRetryWaitTimeOnRateLimitedRequests,
    };
}
