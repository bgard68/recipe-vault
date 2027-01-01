using Microsoft.Extensions.Options;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Keeps one user's reads and saves below what ends the photos for everybody, and all visitors' reads of shared
/// links together below their part of the day, also when many are sent at the same moment. What a request reads
/// is only known when it is over, so while it runs the most that it can read (<see cref="DatabaseCost"/>) is kept
/// free for it, and one for which there is no room waits for the others.
/// <para>
/// Reads also stay below where the saves end, so that loading much never stops the user from saving.
/// </para>
/// <para>
/// Waiting and not refusing, because the web app sends requests together too: the list, the meal plan and the
/// shopping list at the start, three photos, up to ten single recipes after a refresh, and all that per tab.
/// With little read today there is room for two whole accounts at once, or for 28 single recipes.
/// </para>
/// </summary>
internal sealed class CallerTurns(
    CallerTraffic callers, DatabaseTraffic everybody, IOptions<DatabaseUsageOptions> options, TimeProvider clock)
{
    /// <summary>
    /// The longest that one call to the database takes, also to one that does not answer: whoever waited for so
    /// long is behind something else, such as a request whose body arrives very slowly.
    /// </summary>
    public static readonly TimeSpan LongestWait = TimeSpan.FromSeconds(20);

    /// <summary>All who open shared links, as one: each address by itself would have room for the whole part.</summary>
    private static readonly DatabaseCaller Visitors = new("", ByAddress: true);

    private readonly long _roomForVisitors = options.Value.SharedMegabytes * DatabaseUsageOptions.BytesPerMegabyte;
    private readonly long _roomToRead = options.Value.CallerSaveMegabytes * DatabaseUsageOptions.BytesPerMegabyte;
    private readonly long _roomToSave = options.Value.RefusePhotosMegabytes * DatabaseUsageOptions.BytesPerMegabyte;
    private readonly Lock _gate = new();

    /// <summary>Only of callers with a request running, so there are never more than requests.</summary>
    private readonly Dictionary<DatabaseCaller, Running> _running = [];

    /// <summary>Null when the turn did not come in time. Otherwise dispose of it when the request reads no more; twice does no harm.</summary>
    /// <exception cref="OperationCanceledException">The caller has left.</exception>
    public async Task<IDisposable?> TakeAsync(
        DatabaseCaller caller, DatabaseCost cost, bool saves, CancellationToken cancellationToken)
    {
        caller = caller.ByAddress ? Visitors : caller;
        if (TryTake(caller, cost, saves, out var changed))
        {
            return new Turn(this, caller, cost);
        }

        using var over = new CancellationTokenSource(LongestWait, clock);
        using var either = CancellationTokenSource.CreateLinkedTokenSource(over.Token, cancellationToken);
        try
        {
            do
            {
                await changed.WaitAsync(either.Token);
            }
            while (!TryTake(caller, cost, saves, out changed));

            return new Turn(this, caller, cost);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            // Not an error: the wait is over, and null says so.
            return null;
        }
    }

    /// <summary>When there is no room, <paramref name="changed"/> ends as soon as there may be.</summary>
    private bool TryTake(DatabaseCaller caller, DatabaseCost cost, bool saves, out Task changed)
    {
        lock (_gate)
        {
            // Alone it always may: the start has checked that there is room for the largest one below each limit.
            if (!_running.TryGetValue(caller, out var running))
            {
                running = new Running();
                _running.Add(caller, running);
            }
            else if (UsedBy(caller) + running.MostBytesWith(cost) >= RoomFor(caller, saves))
            {
                changed = running.Changed;
                return false;
            }

            running.Add(cost);
            changed = Task.CompletedTask;
            return true;
        }
    }

    private long UsedBy(DatabaseCaller caller) => caller.ByAddress ? everybody.ReadForSharedLinks : callers.Used(caller);

    private long RoomFor(DatabaseCaller caller, bool saves) => caller.ByAddress ? _roomForVisitors : saves ? _roomToSave : _roomToRead;

    private void Release(DatabaseCaller caller, DatabaseCost cost)
    {
        lock (_gate)
        {
            var running = _running[caller];
            running.Remove(cost);
            if (running.IsEmpty)
            {
                _running.Remove(caller);
            }
        }
    }

    private sealed class Turn(CallerTurns turns, DatabaseCaller caller, DatabaseCost cost) : IDisposable
    {
        private bool _isOver;

        public void Dispose()
        {
            if (!Interlocked.Exchange(ref _isOver, true))
            {
                turns.Release(caller, cost);
            }
        }
    }

    /// <summary>What one caller has running. Not thread-safe: <see cref="CallerTurns"/> locks.</summary>
    private sealed class Running
    {
        private readonly Dictionary<string, int> _edits = new(StringComparer.Ordinal);
        private TaskCompletionSource _changed = New();
        private long _bytes;
        private int _requests;

        public bool IsEmpty => _requests == 0;

        /// <summary>Ends when one of them is over.</summary>
        public Task Changed => _changed.Task;

        /// <summary>The most that all can still read when <paramref name="cost"/> runs too.</summary>
        public long MostBytesWith(DatabaseCost cost) => _bytes + Extra(cost);

        public void Add(DatabaseCost cost)
        {
            _requests++;
            _bytes += Extra(cost);
            if (cost.Edits is { } id)
            {
                _edits[id] = _edits.GetValueOrDefault(id) + 1;
            }
        }

        public void Remove(DatabaseCost cost)
        {
            if (cost.Edits is { } id && --_edits[id] == 0)
            {
                _edits.Remove(id);
            }

            _requests--;
            _bytes -= Extra(cost);
            var over = _changed;
            _changed = New();
            over.SetResult();
        }

        /// <summary>
        /// For a change of a recipe that others change too: of two, one reads twice; the third and every further
        /// one can read three times, and then gives up.
        /// </summary>
        private long Extra(DatabaseCost cost) =>
            cost.Bytes * (cost.Edits is { } id ? Math.Min(_edits.GetValueOrDefault(id) + 1, 3) : 1);

        /// <summary>Who waits goes on by itself and not inside the lock.</summary>
        private static TaskCompletionSource New() => new(TaskCreationOptions.RunContinuationsAsynchronously);
    }
}
