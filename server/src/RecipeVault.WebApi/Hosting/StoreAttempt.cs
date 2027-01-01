using RecipeVault.Application.Recipes;

namespace RecipeVault.WebApi.Hosting;

/// <summary>Attempts to get an answer from the store, each given up on in time: for the background checks.</summary>
internal static class StoreAttempt
{
    /// <summary>
    /// The quick attempts of <paramref name="schedule"/>: null as soon as one gets an answer, otherwise why the
    /// last one did not.
    /// </summary>
    /// <exception cref="OperationCanceledException">The app is shutting down (<paramref name="stoppingToken"/>).</exception>
    public static async Task<Exception?> SeveralAsync(
        StoreProbe probe, StoreCheckSchedule schedule, TimeProvider clock, ILogger logger, CancellationToken stoppingToken)
    {
        for (var attempt = 0; ; attempt++)
        {
            var error = await TryAsync(probe, schedule.AttemptTimeout, stoppingToken);
            if (error is null || attempt == schedule.RetryDelays.Count)
            {
                return error;
            }

            // Types only, as in StartupStoreCheck.
            logger.LogInformation(
                "Store check: attempt {Attempt} failed ({ErrorType}, cause {Cause}); trying again",
                attempt + 1,
                error.GetType().Name,
                error.InnerException?.GetType().Name);
            await Task.Delay(schedule.RetryDelays[attempt], clock, stoppingToken);
        }
    }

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
