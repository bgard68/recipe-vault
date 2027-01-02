using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The longest one call to PostgreSQL may take, its retries included: as for Cosmos DB, it leaves 10 of the
/// web app's 30 seconds for the rest of the request.
/// <para>
/// A write that ran into the limit while it was being committed may still be stored. Sending it again is
/// safe for the reasons it is with Cosmos DB: keyed saves only create, and the others name a version.
/// </para>
/// </summary>
internal static class PostgresCallLimit
{
    public static readonly TimeSpan MaxTime = TimeSpan.FromSeconds(20);

    /// <summary>When the call is told to stop. With a server that answers, it then ends at once and nothing is left running.</summary>
    private static readonly TimeSpan StopAfter = TimeSpan.FromSeconds(16);

    /// <summary>
    /// When the caller gets an answer even if the call has not stopped: on a silent network the driver waits
    /// for its own request to cancel, whatever it is told. By the computer's clock, as the driver's waits are. With
    /// two seconds to spare, as for those waits (<see cref="PostgresConnections.CommandTimeoutSeconds"/>).
    /// </summary>
    private static readonly TimeSpan AnswerAfter = TimeSpan.FromSeconds(18);

    /// <summary>
    /// Runs <paramref name="call"/> with a token that is cancelled by the caller or at the limit. The call may
    /// still be ending when this has thrown, so it must not change anything its caller goes on to use.
    /// </summary>
    /// <exception cref="RecipeStoreException">Unavailable: no answer within <see cref="MaxTime"/>.</exception>
    public static async Task<T> RunAsync<T>(Func<CancellationToken, Task<T>> call, TimeProvider clock, CancellationToken cancellationToken)
    {
        var running = RunUntilStoppedAsync(call, clock, cancellationToken);
        try
        {
            return await running.WaitAsync(AnswerAfter, CancellationToken.None);
        }
        catch (TimeoutException error) when (!running.IsCompleted)
        {
            // Not swallowed: rethrown as the store's state. The call ends by itself, with its connection, and
            // how it fails then says nothing new, so that failure is only marked as seen.
            _ = running.ContinueWith(
                static ended => _ = ended.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
            throw NoAnswer(error);
        }
    }

    private static async Task<T> RunUntilStoppedAsync<T>(
        Func<CancellationToken, Task<T>> call, TimeProvider clock, CancellationToken cancellationToken)
    {
        using var limit = new CancellationTokenSource(StopAfter, clock);
        using var either = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, limit.Token);
        try
        {
            return await call(either.Token);
        }
        catch (OperationCanceledException error) when (limit.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
        {
            // Not swallowed: the caller did not cancel, so the limit did.
            throw NoAnswer(error);
        }
    }

    private static RecipeStoreException NoAnswer(Exception error) =>
        new(
            RecipeStoreFailureKind.Unavailable,
            retryAfter: null,
            activityId: null,
            new TimeoutException($"PostgreSQL did not answer within {MaxTime.TotalSeconds} seconds.", error));
}
