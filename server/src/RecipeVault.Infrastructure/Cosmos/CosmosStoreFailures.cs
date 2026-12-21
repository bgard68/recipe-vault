using System.Net;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Turns a Cosmos DB failure that is the store's state into the Application's
/// <see cref="RecipeStoreException"/>: 429 is <see cref="RecipeStoreFailureKind.Throttled"/> (with
/// the server's retry hint), 503 and 408 are <see cref="RecipeStoreFailureKind.Unavailable"/>.
/// Every other exception, including a Cosmos 413 (which the size check before every batch is there
/// to prevent) and any other status, is not translated and stays the exception it was.
/// </summary>
public static class CosmosStoreFailures
{
    /// <summary>The translated exception, or null when <paramref name="exception"/> is not one this translates.</summary>
    public static RecipeStoreException? Translate(Exception? exception) => exception switch
    {
        CosmosException cosmos => Translate(cosmos.StatusCode, cosmos.RetryAfter, cosmos.ActivityId, cosmos),
        CosmosBatchException batch => Translate(batch.StatusCode, batch.RetryAfter, batch.ActivityId, batch),
        _ => null,
    };

    /// <summary>
    /// Runs one store call and rethrows a translatable failure as <see cref="RecipeStoreException"/>.
    /// Anything else -- other failures, cancellation -- propagates untouched.
    /// </summary>
    public static async Task<T> GuardAsync<T>(Func<Task<T>> call)
    {
        ArgumentNullException.ThrowIfNull(call);
        try
        {
            return await call();
        }
        catch (Exception error) when (Translate(error) is { } translated)
        {
            // Not swallowed: the filter only matches a Cosmos 429/503/408, which is rethrown as the
            // Application's exception with the original kept as its inner exception.
            throw translated;
        }
    }

    /// <inheritdoc cref="GuardAsync{T}(Func{Task{T}})"/>
    public static async Task GuardAsync(Func<Task> call)
    {
        ArgumentNullException.ThrowIfNull(call);
        try
        {
            await call();
        }
        catch (Exception error) when (Translate(error) is { } translated)
        {
            // Not swallowed: as above, a Cosmos 429/503/408 is rethrown as the Application's exception.
            throw translated;
        }
    }

    private static RecipeStoreException? Translate(HttpStatusCode status, TimeSpan? retryAfter, string? activityId, Exception original) => status switch
    {
        HttpStatusCode.TooManyRequests => new RecipeStoreException(RecipeStoreFailureKind.Throttled, retryAfter, activityId, original),
        HttpStatusCode.ServiceUnavailable => new RecipeStoreException(RecipeStoreFailureKind.Unavailable, retryAfter, activityId, original),
        // The store did not answer in time: temporarily unavailable from the caller's side.
        HttpStatusCode.RequestTimeout => new RecipeStoreException(RecipeStoreFailureKind.Unavailable, retryAfter, activityId, original),
        _ => null,
    };
}
