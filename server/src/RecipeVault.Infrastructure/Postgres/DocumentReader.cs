using System.Runtime.CompilerServices;
using Npgsql;
using NpgsqlTypes;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Reads the documents of one partition over one open connection. <see cref="PostgresDatabase"/> makes it;
/// the partition is fixed for its life, so nothing done through it can reach another user's documents.
/// Expired documents are left out unless the method's name says otherwise.
/// </summary>
internal class DocumentReader(NpgsqlConnection connection, string partition, TimeProvider clock)
{
    /// <summary>The time that decides here what has expired, for a document that gets an end of its own.</summary>
    public DateTimeOffset Now => clock.GetUtcNow().ToUniversalTime();

    public Task<DocumentRow?> FindAsync(string id, CancellationToken cancellationToken) =>
        OneAsync(DocumentSql.Find, id, withData: false, cancellationToken);

    /// <summary>The version <see cref="FindAsync"/> would give, without reading the document; null when there is none.</summary>
    public Task<string?> VersionAsync(string id, CancellationToken cancellationToken) =>
        VersionAsync(DocumentSql.Version, id, cancellationToken);

    /// <summary>As <see cref="FindAsync"/>, with <see cref="DocumentRow.Data"/>.</summary>
    public Task<DocumentRow?> FindWithDataAsync(string id, CancellationToken cancellationToken) =>
        OneAsync(DocumentSql.FindWithData, id, withData: true, cancellationToken);

    /// <summary>For the deleted recipes, whose port says that it returns expired ones too.</summary>
    public Task<DocumentRow?> FindAlsoExpiredAsync(string id, CancellationToken cancellationToken) =>
        OneAsync(DocumentSql.FindAlsoExpired, id, withData: false, cancellationToken);

    /// <summary>Those of the given kind that have one of the ids, in no set order.</summary>
    public async Task<List<DocumentRow>> FindManyAsync(string docType, IEnumerable<string> ids, CancellationToken cancellationToken)
    {
        await using var command = OfKind(DocumentSql.FindMany, docType);
        AddIds(command, "ids", ids);
        return await RowsAsync(command, cancellationToken).ToListAsync(cancellationToken);
    }

    /// <summary>All of one kind, highest sort key first, each read from the connection when the caller gets to it.</summary>
    public IAsyncEnumerable<DocumentRow> ListAsync(string docType, CancellationToken cancellationToken) =>
        StreamAsync(DocumentSql.List, docType, cancellationToken);

    /// <summary>As <see cref="ListAsync"/>, for the deleted recipes, whose port says that it returns expired ones too.</summary>
    public IAsyncEnumerable<DocumentRow> ListAlsoExpiredAsync(string docType, CancellationToken cancellationToken) =>
        StreamAsync(DocumentSql.ListAlsoExpired, docType, cancellationToken);

    /// <summary>At most <paramref name="limit"/> of one kind, in the order of <see cref="ListAsync"/>, after a position or from the start.</summary>
    public async Task<List<DocumentRow>> PageAsync(string docType, DocumentPosition? after, int limit, CancellationToken cancellationToken)
    {
        await using var command = OfKind(after is null ? DocumentSql.FirstPage : DocumentSql.NextPage, docType);
        command.Parameters.AddWithValue("limit", NpgsqlDbType.Integer, limit);
        if (after is { } position)
        {
            AddText(command, "after_key", position.SortKey);
            AddText(command, "after_id", position.Id);
        }

        return await RowsAsync(command, cancellationToken).ToListAsync(cancellationToken);
    }

    public async Task<int> CountAsync(string docType, CancellationToken cancellationToken)
    {
        await using var command = OfKind(DocumentSql.Count, docType);
        return checked((int)(long)(await command.ExecuteScalarAsync(cancellationToken))!);
    }

    /// <summary>How many bytes the JSON of one kind takes, without those ids. Reads none of it.</summary>
    public async Task<long> BodyBytesAsync(string docType, IEnumerable<string> exceptIds, CancellationToken cancellationToken)
    {
        await using var command = OfKind(DocumentSql.BodyBytes, docType);
        AddIds(command, "except_ids", exceptIds);
        return (long)(await command.ExecuteScalarAsync(cancellationToken))!;
    }

    protected async Task<DocumentRow?> OneAsync(string sql, string id, bool withData, CancellationToken cancellationToken)
    {
        if (!PostgresText.CanStore(id))
        {
            return null;
        }

        await using var command = Command(sql);
        AddText(command, "id", id);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? Row(reader, withData) : null;
    }

    protected async Task<string?> VersionAsync(string sql, string id, CancellationToken cancellationToken)
    {
        if (!PostgresText.CanStore(id))
        {
            return null;
        }

        await using var command = Command(sql);
        AddText(command, "id", id);
        return (string?)await command.ExecuteScalarAsync(cancellationToken);
    }

    protected NpgsqlCommand OfKind(string sql, string docType)
    {
        var command = Command(sql);
        AddText(command, "doc_type", docType);
        return command;
    }

    /// <summary>The only place a command is made, so every one has the partition.</summary>
    protected NpgsqlCommand Command(string sql)
    {
        var command = new NpgsqlCommand(sql, connection);
        AddText(command, "partition", partition);
        command.Parameters.AddWithValue("now", NpgsqlDbType.TimestampTz, Now);
        return command;
    }

    protected static void AddText(NpgsqlCommand command, string name, string value) =>
        command.Parameters.AddWithValue(name, NpgsqlDbType.Text, value);

    protected static void AddIds(NpgsqlCommand command, string name, IEnumerable<string> ids) =>
        command.Parameters.AddWithValue(name, NpgsqlDbType.Array | NpgsqlDbType.Text, ids.Where(PostgresText.CanStore).ToArray());

    private async IAsyncEnumerable<DocumentRow> StreamAsync(
        string sql, string docType, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await using var command = OfKind(sql, docType);
        await foreach (var row in RowsAsync(command, cancellationToken))
        {
            yield return row;
        }
    }

    private static async IAsyncEnumerable<DocumentRow> RowsAsync(
        NpgsqlCommand command, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            yield return Row(reader, withData: false);
        }
    }

    protected static DocumentRow Row(NpgsqlDataReader reader, bool withData) => new(
        reader.GetString(0),
        reader.GetString(1),
        reader.GetString(2),
        reader.GetString(3),
        reader.GetString(4),
        reader.IsDBNull(5) ? null : reader.GetFieldValue<DateTimeOffset>(5),
        withData && !reader.IsDBNull(6) ? reader.GetFieldValue<byte[]>(6) : null);
}
