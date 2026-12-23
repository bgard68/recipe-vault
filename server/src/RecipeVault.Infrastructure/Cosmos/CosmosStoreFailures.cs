using System.Net;
using Azure.Identity;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Turns a Cosmos DB failure that is the store's state into the Application's
/// <see cref="RecipeStoreException"/>: 429 is <see cref="RecipeStoreFailureKind.Throttled"/> (with
/// the server's retry hint), 503 and 408 are <see cref="RecipeStoreFailureKind.Unavailable"/>. So
/// are the two failures that the SDK passes on as they are, because they come before the database
/// itself is asked: an <see cref="HttpRequestException"/> (looking up the account or the data's
/// address failed) and an <see cref="AuthenticationFailedException"/> (no token from the identity).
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
        HttpRequestException => new RecipeStoreException(RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, exception),
        AuthenticationFailedException => new RecipeStoreException(RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, exception)
        {
            CredentialFailed = true,
        },
        _ => null,
    };

    /// <summary>
    /// Runs one store call under <see cref="CosmosCallLimit"/> and rethrows a translatable failure as
    /// <see cref="RecipeStoreException"/>. Anything else -- other failures, the caller's cancellation
    /// -- propagates untouched. <paramref name="call"/> must pass on the token it is given. Work made
    /// of many round trips guards each of them instead, or the limit would cut it off.
    /// </summary>
    public static Task<T> GuardAsync<T>(Func<CancellationToken, Task<T>> call, TimeProvider clock, CancellationToken cancellationToken) =>
        TranslateAsync(() => CosmosCallLimit.RunAsync(call, clock, cancellationToken));

    /// <inheritdoc cref="GuardAsync{T}(Func{CancellationToken, Task{T}}, TimeProvider, CancellationToken)"/>
    public static Task GuardAsync(Func<CancellationToken, Task> call, TimeProvider clock, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(call);
        return GuardAsync<object?>(
            async token =>
            {
                await call(token);
                return null;
            },
            clock,
            cancellationToken);
    }

    /// <summary>
    /// As <see cref="GuardAsync{T}(Func{CancellationToken, Task{T}}, TimeProvider, CancellationToken)"/>
    /// without the limit: for a call that guards each of its own round trips.
    /// </summary>
    public static async Task<T> TranslateAsync<T>(Func<Task<T>> call)
    {
        ArgumentNullException.ThrowIfNull(call);
        try
        {
            return await call();
        }
        catch (Exception error) when (Translate(error) is { } translated)
        {
            // Not swallowed: the filter only matches the failures named above, which are rethrown as
            // the Application's exception with the original kept as its inner exception.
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
