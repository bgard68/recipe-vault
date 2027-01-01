using System.Data;
using System.Security.Cryptography;
using Npgsql;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>Makes one backup file: read in one transaction, encrypted on the way, read back, and only then given its name.</summary>
internal static class BackupMaker
{
    /// <summary>
    /// Null, with nothing written, when <paramref name="unlessSameAs"/> already holds all there is, for the same key.
    /// Whatever goes wrong, what was written of the file is deleted.
    /// </summary>
    public static async Task<StoredBackup?> MakeAsync(
        NpgsqlConnection connection, BackupSettings settings, BackupHeader? unlessSameAs, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await BackupSql.RunAsync(connection, BackupSql.AllowLongTransaction, cancellationToken);

        // All reads see the database as it was at the first one, whatever is stored meanwhile.
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken);
        await BackupSql.RunAsync(connection, BackupSql.ReadOnly, cancellationToken);
        var summary = await BackupSql.SummaryAsync(connection, cancellationToken);
        if (unlessSameAs is not null && unlessSameAs.Fingerprint == summary.Fingerprint
            && unlessSameAs.Documents == summary.Documents && unlessSameAs.KeyId == settings.Key.Id)
        {
            return null;
        }

        var header = new BackupHeader(now, summary.Documents, summary.Bytes, summary.Fingerprint, settings.Key.Id);
        var partial = settings.Folder.NewPartialPath();
        var fileKey = RandomNumberGenerator.GetBytes(ChunkCipher.KeyBytes);
        try
        {
            var written = await WriteAsync(connection, settings, partial, header, fileKey, cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            await CheckAsync(partial, written, fileKey, cancellationToken);
            return settings.Folder.Publish(partial, header);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(fileKey);

            DeletePartial(partial);
        }
    }

    private static void DeletePartial(string partial)
    {
        try
        {
            // Gone already when it was given its name; File.Delete does not mind.
            File.Delete(partial);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // Only after a failure, which is on its way out and must not be hidden by this one. A sweep an
            // hour later or more deletes what is left (BackupFolder.StalePartials).
        }
    }

    private static async Task<BackupPreamble> WriteAsync(
        NpgsqlConnection connection,
        BackupSettings settings,
        string partial,
        BackupHeader header,
        byte[] fileKey,
        CancellationToken cancellationToken)
    {
        await using var file = settings.Folder.Create(partial);
        var preamble = await BackupPreamble.WriteAsync(file, header, settings.Key.Wrap(fileKey), cancellationToken);
        await using (var documents = await connection.BeginRawBinaryCopyAsync(BackupSql.CopyOut, cancellationToken))
        {
            await BackupPayload.WriteAsync(documents, file, fileKey, preamble, settings.MaxTotalBytes, cancellationToken);
        }

        if (file is FileStream real)
        {
            // To the disk itself: after a power cut, the name must not be there without the contents. No test can
            // notice if this line goes: until the power is cut, the system shows the same file with and without it.
            real.Flush(flushToDisk: true);
        }

        return preamble;
    }

    /// <summary>
    /// Reads the file again and opens every chunk, with the key that is still in memory. All but one thing is
    /// checked by this: that the private key opens the file's own key, which only the restore tool can try.
    /// </summary>
    private static async Task CheckAsync(string partial, BackupPreamble written, byte[] fileKey, CancellationToken cancellationToken)
    {
        await using var file = BackupFolder.Open(partial);
        var read = await BackupPreamble.ReadAsync(file, cancellationToken);
        if (!read.Hash.AsSpan().SequenceEqual(written.Hash))
        {
            throw BackupException.Damaged("The backup is not on the disk as it was written.");
        }

        await BackupPayload.ReadAsync(file, fileKey, read, Stream.Null, cancellationToken);
    }
}
