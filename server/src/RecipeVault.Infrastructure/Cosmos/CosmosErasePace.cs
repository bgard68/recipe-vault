using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The pace at which whole lists are erased, one for the app: one erase at a time, and each delete waits
/// until what the one before it cost is spread out. Per request it would not hold, because requests at the
/// same moment add up, and all users share the same request units.
/// <para>
/// It is kept in this process. That is enough because the API runs as one instance (App Service F1 cannot
/// have more) and its store is a singleton; with more instances each would have a pace of its own.
/// </para>
/// </summary>
public sealed class CosmosErasePace(TimeProvider clock)
{
    /// <summary>
    /// The longest wait for another erase to end. A full list takes about a minute and the web app waits 90
    /// seconds for an answer, so whoever waited longer could not finish in time.
    /// </summary>
    public static readonly TimeSpan MaxWait = TimeSpan.FromSeconds(15);

    /// <summary>
    /// The web app sends a refused delete twice more, each time after this wait: the longest it accepts
    /// (MAX_RETRY_AFTER_MS in src/api/retryPolicy.ts). With the waits here that is 65 seconds, so it usually
    /// outlasts one erase of a full list.
    /// </summary>
    public static readonly TimeSpan RetryAfter = TimeSpan.FromSeconds(10);

    private readonly SemaphoreSlim _turn = new(1, 1);
    private readonly long _start = clock.GetTimestamp();

    /// <summary>When the next delete may start, counted from <see cref="_start"/>. Only whoever has the turn uses it.</summary>
    private TimeSpan _free = TimeSpan.Zero;

    /// <summary>Runs <paramref name="erase"/> when no other runs. However it ends, the next one may start.</summary>
    /// <exception cref="RecipeStoreException">Throttled: another erase did not end within <see cref="MaxWait"/>.</exception>
    public async Task RunAsync(Func<Task> erase, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(erase);
        await WaitForTurnAsync(cancellationToken);
        try
        {
            await erase();
        }
        finally
        {
            _turn.Release();
        }
    }

    /// <summary>
    /// Runs one delete, which returns its cost in request units, once the cost of the one before it is spread
    /// out, also when that was another user's. Only inside <see cref="RunAsync"/>.
    /// </summary>
    public async Task DeleteAsync(double chargePerSecond, Func<Task<double>> delete, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(delete);
        var early = _free - clock.GetElapsedTime(_start);
        if (early > TimeSpan.Zero)
        {
            await Task.Delay(early, clock, cancellationToken);
        }

        var started = clock.GetElapsedTime(_start);
        var charge = await delete();
        _free = started + TimeSpan.FromSeconds(charge / chargePerSecond);
    }

    private async Task WaitForTurnAsync(CancellationToken cancellationToken)
    {
        using var limit = new CancellationTokenSource(MaxWait, clock);
        using var either = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, limit.Token);
        try
        {
            await _turn.WaitAsync(either.Token);
        }
        catch (OperationCanceledException error) when (limit.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
        {
            // Not swallowed: the caller did not cancel, so the limit did. It is told to come back.
            throw new RecipeStoreException(
                RecipeStoreFailureKind.Throttled,
                RetryAfter,
                activityId: null,
                new TimeoutException($"Another erase did not end within {MaxWait.TotalSeconds} seconds.", error));
        }
    }
}
