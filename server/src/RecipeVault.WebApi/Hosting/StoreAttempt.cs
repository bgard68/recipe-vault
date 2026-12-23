using RecipeVault.Application.Recipes;

namespace RecipeVault.WebApi.Hosting;

/// <summary>One attempt to get an answer from the store, given up on in time: for both background checks.</summary>
internal static class StoreAttempt
{
    /// <summary>Null when the store answered within <paramref name="timeout"/>, otherwise why it did not.</summary>
    /// <exception cref="OperationCanceledException">The app is shutting down (<paramref name="stoppingToken"/>).</exception>
    public static async Task<Exception?> TryAsync(StoreProbe probe, TimeSpan timeout, CancellationToken stoppingToken)
    {
        try
        {
            await ReadOnceAsync(probe, timeout, stoppingToken);
            return null;
        }
        catch (Exception error) when (!stoppingToken.IsCancellationRequested)
        {
            // Any failure at all (throttled, unreachable, refused, no such container, this
            // attempt's timeout) means the same here: the store did not answer. Letting it out
            // would stop the whole API. The caller logs it, and the health endpoint reports it.
            return error;
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            // Only during a shutdown: the filter above takes every error before one. The host ends a
            // cancelled check quietly, but would throw this error out of its own stop. So it leaves as
            // the cancellation, with the error inside. Nobody logs it, and nothing is lost by that:
            // the app that wanted the store's answer is going away.
            throw new OperationCanceledException("The app is shutting down.", error, stoppingToken);
        }
    }

    private static async Task ReadOnceAsync(StoreProbe probe, TimeSpan timeout, CancellationToken stoppingToken)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
        limit.CancelAfter(timeout);

        // WaitAsync as well as the token, so the attempt ends on time even if some step of the
        // store client (its first connection, getting a token) does not watch for cancellation.
        await probe.ReadAsync(limit.Token).WaitAsync(limit.Token);
    }
}
