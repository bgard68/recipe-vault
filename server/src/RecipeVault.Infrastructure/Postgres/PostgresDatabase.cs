using Npgsql;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Postgres.Backup;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The one way the stores reach PostgreSQL. Every call names the partition it may touch: a user's id, or the
/// name of a partition of the app's own. A failure that is the store's state leaves as
/// <see cref="RecipeStoreException"/> (<see cref="PostgresFailures"/>).
/// <para>
/// The work passed in may run more than once, so it must only use the reader or writer it is given and set
/// nothing outside itself. It must not call the gateway again, which would hold a second connection.
/// </para>
/// </summary>
internal sealed class PostgresDatabase(
    NpgsqlDataSource source, TimeProvider clock, PostgresDailyPurge? dailyPurge = null, BackupTrigger? backup = null)
{
    /// <summary>How often a write is tried in all when it and another one block each other.</summary>
    public const int MaxDeadlockAttempts = 4;

    /// <summary>Reads, within <see cref="PostgresCallLimit.MaxTime"/>. Tried once more when the connection was lost.</summary>
    public Task<T> ReadAsync<T>(
        string partition, Func<DocumentReader, CancellationToken, Task<T>> read, CancellationToken cancellationToken) =>
        RunAsync(token => ReadOnceMoreAsync(partition, read, token), partition, cancellationToken);

    /// <summary>
    /// As <see cref="ReadAsync"/>, for a read of all a user has, which may take longer than one call may: only
    /// each wait for the database is limited (<see cref="PostgresConnections.CommandTimeoutSeconds"/>).
    /// </summary>
    public async Task<T> ReadLongAsync<T>(
        string partition, Func<DocumentReader, CancellationToken, Task<T>> read, CancellationToken cancellationToken)
    {
        RequirePartition(partition);
        var result = await PostgresFailures.TranslateAsync(() => ReadOnceMoreAsync(partition, read, cancellationToken));
        await AfterUseAsync();
        return result;
    }

    /// <summary>
    /// Runs <paramref name="write"/> in one transaction (READ COMMITTED) and commits it, unless it threw or
    /// called <see cref="DocumentWriter.Abandon"/>. Tried again after a deadlock, and once when the connection
    /// was lost before the commit: in both cases nothing was stored. Once the commit has been sent it is never
    /// tried again, because it may have been done.
    /// </summary>
    public Task<T> WriteAsync<T>(
        string partition, Func<DocumentWriter, CancellationToken, Task<T>> write, CancellationToken cancellationToken) =>
        RunAsync(token => WriteWithRetriesAsync(partition, write, token), partition, cancellationToken);

    private async Task<T> RunAsync<T>(Func<CancellationToken, Task<T>> call, string partition, CancellationToken cancellationToken)
    {
        RequirePartition(partition);
        var result = await PostgresFailures.TranslateAsync(() => PostgresCallLimit.RunAsync(call, clock, cancellationToken));
        await AfterUseAsync();
        return result;
    }

    private async Task<T> ReadOnceMoreAsync<T>(
        string partition, Func<DocumentReader, CancellationToken, Task<T>> read, CancellationToken cancellationToken)
    {
        try
        {
            return await ReadOnceAsync(partition, read, cancellationToken);
        }
        catch (Exception error) when (PostgresFailures.IsConnectionLost(error))
        {
            // Not swallowed: the read runs again, and a second failure reaches the caller. The other idle
            // connections are likely lost with this one.
            source.Clear();
            return await ReadOnceAsync(partition, read, cancellationToken);
        }
    }

    private async Task<T> ReadOnceAsync<T>(
        string partition, Func<DocumentReader, CancellationToken, Task<T>> read, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var connection = await source.OpenConnectionAsync(cancellationToken);
        return await read(new DocumentReader(connection, partition, clock), cancellationToken);
    }

    private async Task<T> WriteWithRetriesAsync<T>(
        string partition, Func<DocumentWriter, CancellationToken, Task<T>> write, CancellationToken cancellationToken)
    {
        var deadlocks = 0;
        var connectionsLost = 0;
        while (true)
        {
            var commit = new CommitState();
            try
            {
                return await WriteOnceAsync(partition, write, commit, cancellationToken);
            }
            catch (Exception error) when (!commit.Sent && PostgresFailures.IsDeadlock(error) && ++deadlocks < MaxDeadlockAttempts)
            {
                // Not swallowed: PostgreSQL undid this transaction for the other one's sake, and it runs again.
                await Task.Delay(TimeSpan.FromMilliseconds(Random.Shared.Next(10, 50 * deadlocks)), cancellationToken);
            }
            catch (Exception error) when (!commit.Sent && PostgresFailures.IsConnectionLost(error) && ++connectionsLost == 1)
            {
                // Not swallowed: without a commit nothing was stored, and it runs again on a new connection.
                source.Clear();
            }
        }
    }

    private async Task<T> WriteOnceAsync<T>(
        string partition, Func<DocumentWriter, CancellationToken, Task<T>> write, CommitState commit, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var connection = await source.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.ReadCommitted, cancellationToken);
        var writer = new DocumentWriter(connection, partition, clock);
        var result = await write(writer, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        if (writer.IsAbandoned)
        {
            await transaction.RollbackAsync(cancellationToken);
        }
        else
        {
            commit.Sent = true;
            await transaction.CommitAsync(cancellationToken);
        }

        return result;
    }

    /// <summary>
    /// What is due once a day, while the database is awake. Neither can fail the call, which is done: the purge
    /// holds it up for a moment, and the backup, which then has less to copy, runs beside it.
    /// </summary>
    private async Task AfterUseAsync()
    {
        if (dailyPurge is not null)
        {
            await dailyPurge.RunIfDueAsync();
        }

        backup?.AfterUse();
    }

    private static void RequirePartition(string partition)
    {
        if (string.IsNullOrEmpty(partition) || !PostgresText.CanStore(partition))
        {
            throw new ArgumentException("A call to the database must name the partition it is for.", nameof(partition));
        }
    }

    private sealed class CommitState
    {
        public bool Sent { get; set; }
    }
}
