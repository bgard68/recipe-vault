using System.Data;
using Npgsql;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Puts a backup into a database whose table is there and empty. Run by the restore tool, never by the app.
/// </summary>
internal static class BackupRestore
{
    /// <summary>A restore may take as long as it takes; the app's role would be cut off after a minute.</summary>
    private const string NoTimeLimits = "SET transaction_timeout = 0; SET idle_in_transaction_session_timeout = 0";

    /// <summary>
    /// Checks the whole file first and only then begins. All or nothing: the documents are read back and
    /// compared with the file, byte for byte, and only then committed.
    /// </summary>
    /// <returns>
    /// What the server says is there now. Its fingerprint is another than the backup's when this server works it out
    /// in another way than the one the backup is from. That is no error: every byte has been compared.
    /// </returns>
    /// <exception cref="BackupException">
    /// Damaged, NotEmpty or Different: the database is as it was, as after every other error. But not after MayBeDone.
    /// </exception>
    public static async Task<TableSummary> RunAsync(BackupFile backup, NpgsqlDataSource target, CancellationToken cancellationToken)
    {
        var digest = await backup.ReadAsync(Stream.Null, cancellationToken);

        await using var connection = await target.OpenConnectionAsync(cancellationToken);
        await BackupSql.RunAsync(connection, NoTimeLimits, cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        await BackupSql.RunAsync(connection, BackupSql.LockTable, cancellationToken);
        if ((await BackupSql.SummaryAsync(connection, cancellationToken)).Documents != 0)
        {
            throw new BackupException(BackupProblem.NotEmpty, "The database holds documents. A backup is only restored into an empty one.");
        }

        await CopyInAsync(backup, connection, cancellationToken);
        var stored = await CompareAsync(backup.Header, digest, connection, cancellationToken);
        await CommitAsync(transaction);
        return stored;
    }

    /// <summary>Whether the database, by its own account, still holds that. For a look after the restore.</summary>
    public static async Task<bool> HoldsAsync(NpgsqlDataSource target, TableSummary summary, CancellationToken cancellationToken)
    {
        await using var connection = await target.OpenConnectionAsync(cancellationToken);
        return summary == await BackupSql.SummaryAsync(connection, cancellationToken);
    }

    /// <summary>No longer to be stopped: a commit that is cut off may have been done, and nobody could say whether it was.</summary>
    private static async Task CommitAsync(NpgsqlTransaction transaction)
    {
        try
        {
            await transaction.CommitAsync(CancellationToken.None);
        }
        catch (Exception error) when (error is NpgsqlException or IOException or TimeoutException)
        {
            // Not swallowed: rethrown as what it means, with the original inside.
            throw new BackupException(
                BackupProblem.MayBeDone,
                "The connection was lost at the very end. The restore may have been done, or not.",
                error);
        }
    }

    private static async Task CopyInAsync(BackupFile backup, NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        await using var table = await connection.BeginRawBinaryCopyAsync(BackupSql.CopyIn, cancellationToken);
        try
        {
            await backup.ReadAsync(table, cancellationToken);
        }
        catch (NpgsqlException error) when (error.InnerException is OperationCanceledException && cancellationToken.IsCancellationRequested)
        {
            // Not swallowed: rethrown as the stop that was asked for, with the original inside. Stopped while it waits
            // to send more of a copy, the driver reports a failed connection.
            await CancelAsync(table);
            throw new OperationCanceledException("The restore was stopped while it was sending.", error, cancellationToken);
        }
        catch
        {
            // Not swallowed. Without this, closing the copy would tell the database that it was complete. No test can
            // notice if it goes, because nothing would be restored either way: the transaction is never committed.
            await CancelAsync(table);
            throw;
        }
    }

    private static async Task CancelAsync(NpgsqlRawCopyStream table)
    {
        try
        {
            await table.CancelAsync();
        }
        catch (Exception error) when (error is NpgsqlException or InvalidOperationException or IOException)
        {
            // The copy has ended already, with a stop or with the connection, or the connection ends here. The
            // caller is about to throw what came first, which is the cause and must not be hidden. Nothing is
            // restored either way: the transaction is never committed.
        }
    }

    private static async Task<TableSummary> CompareAsync(
        BackupHeader header, PayloadDigest digest, NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        PayloadDigest stored;
        await using (var table = await connection.BeginRawBinaryCopyAsync(BackupSql.CopyOut, cancellationToken))
        {
            stored = await BackupPayload.CopyAsync(table, Stream.Null, cancellationToken);
        }

        var summary = await BackupSql.SummaryAsync(connection, cancellationToken);
        return stored.Matches(digest.ToBytes()) && (summary.Documents, summary.Bytes) == (header.Documents, header.Bytes)
            ? summary
            : throw new BackupException(BackupProblem.Different, "What was restored is not what is in the backup, so it was undone.");
    }
}
