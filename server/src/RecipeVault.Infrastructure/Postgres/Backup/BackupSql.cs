using Npgsql;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>How much is stored, and a number that changes when any of it does.</summary>
internal sealed record TableSummary(long Documents, long Bytes, string Fingerprint)
{
    public static TableSummary Of(BackupHeader header) => new(header.Documents, header.Bytes, header.Fingerprint);
}

/// <summary>
/// The statements of backup and restore, on all partitions. Every column is named, so a column that is added
/// later does not change what an old backup means; it has to be added here too.
/// </summary>
internal static class BackupSql
{
    private const string Table = "recipevault.documents";

    private const string Columns = "partition, id, doc_type, body, data, sort_key, version, updated_at, expires_at";

    /// <summary>In the order of the key, so that two tables with the same documents give the same bytes.</summary>
    public const string CopyOut = $"COPY (SELECT {Columns} FROM {Table} ORDER BY partition, id) TO STDOUT (FORMAT BINARY)";

    public const string CopyIn = $"COPY {Table} ({Columns}) FROM STDIN (FORMAT BINARY)";

    /// <summary>Nobody else can write to the table until the restore is done or undone.</summary>
    public const string LockTable = $"LOCK TABLE {Table} IN SHARE ROW EXCLUSIVE MODE";

    /// <summary>
    /// Without reading a text or a picture: their sizes are known without, and every write gives a document a
    /// new version, so the versions stand for what is stored.
    /// </summary>
    public const string Summary =
        $"""
        SELECT count(*),
            coalesce(sum(octet_length(body)::bigint + coalesce(octet_length(data), 0)), 0)::bigint,
            coalesce(sum(hashtextextended(
                concat_ws(chr(31), partition, id, doc_type, version, extract(epoch FROM expires_at)), 0)), 0)::text
        FROM {Table}
        """;

    /// <summary>
    /// For this connection until it goes back to the pool. The app's role ends a transaction after a minute,
    /// which a whole backup on a small server can need more than, and one in which nothing is asked after half a
    /// minute, which a slow disk can take for the last of the file. <see cref="BackupTrigger.MaxTime"/> is the limit here.
    /// </summary>
    public const string AllowLongTransaction =
        "SET transaction_timeout = '15min'; SET idle_in_transaction_session_timeout = '15min'";

    public const string ReadOnly = "SET TRANSACTION READ ONLY";

    public static async Task<TableSummary> SummaryAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand(Summary, connection);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        await reader.ReadAsync(cancellationToken);
        return new TableSummary(reader.GetInt64(0), reader.GetInt64(1), reader.GetString(2));
    }

    public static async Task RunAsync(NpgsqlConnection connection, string sql, CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }
}
