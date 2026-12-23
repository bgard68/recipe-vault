using RecipeVault.Application.Recipes;

namespace RecipeVault.WebApi.Hosting;

/// <summary>One attempt to get an answer from the store, given up on in time: for both background checks.</summary>
internal static class StoreAttempt
{
    /// <summary>Null when the store answered within <paramref name="timeout"/>, otherwise why it did not.</summary>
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
            // would stop the whole API. The caller logs it, and the health endpoint reports it. When
            // the app is shutting down it is not caught, and the host ends the check quietly.
            return error;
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
