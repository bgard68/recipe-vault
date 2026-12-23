using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The longest one call to Cosmos DB may take. Left to itself the SDK goes on trying for 30 to 37
/// seconds when the data connection is refused or dropped, and for about 250 when the lookup of the
/// data's address fails (measured with a fake front end, December 2026), while the web app gives a
/// request 30 seconds (API_ATTEMPT_TIMEOUT_MS in src/api/retryPolicy.ts).
/// <para>
/// It is per call and not per request, so that work made of many calls (the full list, the size
/// check, delete-all) goes on for as long as each of them is answered in time.
/// </para>
/// <para>
/// A write that ran into the limit may still be stored, also after the caller was told
/// "unavailable", exactly as when its answer is lost on the way. Sending it again is safe for the
/// same reasons: keyed saves are create-only at ids made from the key, updates and conditional
/// deletes name the version they expect, and a delete of what is gone deletes nothing.
/// </para>
/// </summary>
public static class CosmosCallLimit
{
    /// <summary>Leaves 10 of the web app's 30 seconds for the answer to arrive, and for the calls before this one.</summary>
    public static readonly TimeSpan MaxTime = TimeSpan.FromSeconds(20);

    /// <summary>
    /// Runs <paramref name="call"/> with a token that is cancelled by the caller or at the limit.
    /// The caller's own cancellation leaves as the cancellation it is.
    /// </summary>
    /// <exception cref="RecipeStoreException">Unavailable: no answer within <see cref="MaxTime"/>.</exception>
    public static async Task<T> RunAsync<T>(
        Func<CancellationToken, Task<T>> call,
        TimeProvider clock,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(call);
        using var limit = new CancellationTokenSource(MaxTime, clock);
        using var either = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, limit.Token);
        try
        {
            // WaitAsync as well as the token, so the call ends on time even if some step of the SDK
            // (its first connection, getting a token) does not watch for cancellation. What such a
            // step comes to later is dropped: the caller has had its answer by then.
            return await call(either.Token).WaitAsync(limit.Token);
        }
        catch (OperationCanceledException error) when (limit.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
        {
            // The wait can end before the limit has reached the call's own token, and leaving here
            // disposes the link between the two: without this the SDK would go on trying unheard.
            await either.CancelAsync();

            // Not swallowed: the caller did not cancel, so the limit did.
            throw new RecipeStoreException(
                RecipeStoreFailureKind.Unavailable,
                retryAfter: null,
                activityId: null,
                new TimeoutException($"Cosmos DB did not answer within {MaxTime.TotalSeconds} seconds.", error));
        }
    }
}
