namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Calls to a disk that is a network share, where a call can hang for minutes: each is waited for only so long,
/// so that a request, such as a delete, is not held up by it. .NET cannot stop such a call, so while one hangs no
/// other is begun: at most one thread is lost, and a late call cannot overtake a newer one.
/// </summary>
/// <param name="limit">The longest a caller waits for its turn, and then for the call.</param>
internal sealed class DiskCalls(TimeSpan limit)
{
    private readonly Lock _turn = new();
    private Task? _hanging;

    /// <exception cref="TimeoutException">The disk did not answer in time, or an earlier call still hangs.</exception>
    public T Run<T>(Func<T> call)
    {
        if (!_turn.TryEnter(limit))
        {
            throw new TimeoutException("The disk is busy.");
        }

        try
        {
            if (_hanging is { IsCompleted: false })
            {
                throw new TimeoutException("An earlier call to the disk has not ended.");
            }

            // A thread of its own: the waiting requests may have taken all those of the pool.
            _hanging = null;
            var running = Task.Factory.StartNew(call, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
            if (Task.WaitAny([running], limit) == 0)
            {
                return running.GetAwaiter().GetResult();
            }

            // How it ends says nothing new to anybody, so a failure is only marked as seen.
            _ = running.ContinueWith(
                static ended => _ = ended.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
            _hanging = running;
            throw new TimeoutException("The disk did not answer in time.");
        }
        finally
        {
            _turn.Exit();
        }
    }
}
