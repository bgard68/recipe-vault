using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Lets only a few checks of a user's total recipe size (<see cref="IRecipeRepository.HoldsMoreThanAsync"/>)
/// run at the same moment, because each holds a page of recipes (up to 4 MB) in memory, more than
/// once while it is read, and the hosting plan has 1 GB. The rest wait their turn. Only saves of a
/// large recipe get here.
/// <para>
/// One user has one check at a time, running or in line for a place, so however many one user sends,
/// they take at most one of the places. Others wait behind a user's whole line only if they share a
/// turn with that user (see <see cref="Turns"/>). A check that has waited <see cref="MaxWait"/> is
/// given up on as a throttled store (a 429 with Retry-After). It comes before the write, so nothing
/// was saved and the request can be sent again.
/// </para>
/// </summary>
public sealed class SizeCheckQueue(TimeProvider clock)
{
    /// <summary>Checks running at once, for all users together.</summary>
    public const int MaxAtOnce = 2;

    /// <summary>
    /// Longest wait in total, for the user's own turn and then for a free place. The web app gives a
    /// request 30 seconds, so this leaves 20 for the check itself and the save.
    /// </summary>
    public static readonly TimeSpan MaxWait = TimeSpan.FromSeconds(10);

    /// <summary>What a request that waited too long is told to wait before it tries again.</summary>
    public static readonly TimeSpan RetryAfter = TimeSpan.FromSeconds(5);

    /// <summary>
    /// A fixed number of turns shared by all users, rather than one per user that would have to be
    /// cleaned up. Two users who share one wait for each other, which costs time and nothing else.
    /// </summary>
    private const int Turns = 64;

    // Not disposed: the queue lives as long as the app, and a semaphore whose wait handle is never
    // asked for holds nothing to release.
    private readonly SemaphoreSlim[] _turns = [.. Enumerable.Range(0, Turns).Select(_ => new SemaphoreSlim(1, 1))];
    private readonly SemaphoreSlim _places = new(MaxAtOnce, MaxAtOnce);

    /// <summary>Which turn the user takes; the same for one user as long as the app runs.</summary>
    public static int TurnOf(string userId) => (int)((uint)StringComparer.Ordinal.GetHashCode(userId) % Turns);

    /// <summary>Runs <paramref name="check"/> when it is the user's turn and there is a free place.</summary>
    /// <exception cref="RecipeStoreException">Throttled: it waited <see cref="MaxWait"/> and did not run.</exception>
    public async Task<T> RunAsync<T>(string userId, Func<Task<T>> check, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(check);

        // Only the waiting is timed: the check itself runs on the caller's token.
        using var limit = new CancellationTokenSource(MaxWait, clock);
        using var waiting = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, limit.Token);

        // The user's own turn first, so one user's waiting checks never stand in line for a place.
        var turn = _turns[TurnOf(userId)];
        await EnterAsync(turn, waiting.Token, cancellationToken);
        try
        {
            await EnterAsync(_places, waiting.Token, cancellationToken);
            try
            {
                return await check();
            }
            finally
            {
                _places.Release();
            }
        }
        finally
        {
            turn.Release();
        }
    }

    private static async Task EnterAsync(SemaphoreSlim semaphore, CancellationToken waiting, CancellationToken caller)
    {
        try
        {
            await semaphore.WaitAsync(waiting);
        }
        catch (OperationCanceledException error) when (!caller.IsCancellationRequested)
        {
            // Not swallowed: the caller did not cancel, so the time limit did, and that is reported
            // as a busy store. Nothing was entered, so there is nothing to release.
            throw new RecipeStoreException(
                RecipeStoreFailureKind.Throttled,
                RetryAfter,
                activityId: null,
                new TimeoutException("Waited too long for other size checks to finish.", error));
        }
    }
}
