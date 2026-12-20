using System.Net;
using Microsoft.Azure.Cosmos;
using RecipeVault.Infrastructure.Cosmos;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// A recipe-store failure that is the store's state rather than a bug: throttled (429), or
/// unavailable (503) or timed out (408), both reported as 503. These are reported with their own
/// status, so a client can back off and retry, instead of as the generic 500. Every other
/// exception is not a <see cref="StoreFailure"/>.
/// </summary>
internal readonly record struct StoreFailure(int StatusCode, TimeSpan? RetryAfter, string? ActivityId)
{
    public const string ThrottledMessage = "The service is busy. Please try again shortly.";
    public const string UnavailableMessage = "The service is temporarily unavailable. Please try again shortly.";

    public string Message => StatusCode == StatusCodes.Status429TooManyRequests ? ThrottledMessage : UnavailableMessage;

    public static StoreFailure? From(Exception? exception) => exception switch
    {
        CosmosException cosmos => From(cosmos.StatusCode, cosmos.RetryAfter, cosmos.ActivityId),
        CosmosBatchException batch => From(batch.StatusCode, batch.RetryAfter, batch.ActivityId),
        _ => null,
    };

    /// <summary>
    /// The Retry-After header value: whole seconds, rounded up, at least 1; 1 when the store gave
    /// no hint. Never 0, so a client cannot be told to retry at once into the same throttle.
    /// </summary>
    public int RetryAfterSeconds =>
        RetryAfter is { } wait && wait > TimeSpan.Zero
            ? (int)Math.Min(int.MaxValue, Math.Ceiling(wait.TotalSeconds))
            : 1;

    private static StoreFailure? From(HttpStatusCode status, TimeSpan? retryAfter, string? activityId) => status switch
    {
        HttpStatusCode.TooManyRequests => new StoreFailure(StatusCodes.Status429TooManyRequests, retryAfter, activityId),
        HttpStatusCode.ServiceUnavailable => new StoreFailure(StatusCodes.Status503ServiceUnavailable, retryAfter, activityId),
        // The store did not answer in time: temporarily unavailable from the caller's side.
        HttpStatusCode.RequestTimeout => new StoreFailure(StatusCodes.Status503ServiceUnavailable, retryAfter, activityId),
        _ => null,
    };
}
