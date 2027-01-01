using Npgsql;
using NpgsqlTypes;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Changes the documents of one partition in one transaction, all or nothing (<see cref="PostgresDatabase.WriteAsync"/>).
/// <para>
/// To keep two transactions from blocking each other, lock and write in this order: the recipe, a deleted
/// recipe's header, its body, pictures. Several documents of one kind are taken in the order of their ids,
/// which the methods for several do themselves.
/// </para>
/// </summary>
internal sealed class DocumentWriter(NpgsqlConnection connection, string partition, TimeProvider clock)
    : DocumentReader(connection, partition, clock)
{
    internal bool IsAbandoned { get; private set; }

    /// <summary>Nothing of this transaction is stored, and the call still returns its answer.</summary>
    public void Abandon() => IsAbandoned = true;

    /// <summary>
    /// The document as it is now, which nobody else can change or delete before this transaction ends. Waits
    /// for one that is changing it, and then sees what that one stored.
    /// </summary>
    public Task<DocumentRow?> LockAsync(string id, CancellationToken cancellationToken) =>
        OneAsync(DocumentSql.Lock, id, withData: false, cancellationToken);

    /// <summary>As <see cref="LockAsync"/>, without reading the document: its version, or null when there is none.</summary>
    public Task<string?> LockVersionAsync(string id, CancellationToken cancellationToken) =>
        VersionAsync(DocumentSql.LockVersion, id, cancellationToken);

    /// <summary>
    /// As <see cref="LockAsync"/>, for a change that is only for one version: a document at another one is
    /// locked too, but not read. Null when there is none.
    /// </summary>
    public async Task<LockedDocument?> LockAtAsync(string id, string version, CancellationToken cancellationToken)
    {
        if (!PostgresText.CanStore(id))
        {
            return null;
        }

        await using var command = Command(DocumentSql.LockAt);
        AddText(command, "id", id);

        // No document is at a version that cannot be stored: as NULL it equals none.
        command.Parameters.AddWithValue("version", NpgsqlDbType.Text, PostgresText.CanStore(version) ? version : DBNull.Value);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken)
            ? new LockedDocument(await reader.IsDBNullAsync(2, cancellationToken) ? null : Row(reader, withData: false))
            : null;
    }

    /// <summary>False, with nothing stored, when there is a document with that id that has not expired.</summary>
    public async Task<bool> InsertAsync(DocumentWrite document, CancellationToken cancellationToken) =>
        await InsertMissingAsync([document], cancellationToken) == 1;

    /// <summary>Stores those whose id is free and returns how many that were. The ids must differ.</summary>
    public Task<int> InsertMissingAsync(IReadOnlyCollection<DocumentWrite> documents, CancellationToken cancellationToken) =>
        StoreAsync(DocumentSql.InsertMissing, documents, cancellationToken);

    /// <summary>Stores them in the place of any that have their ids. The ids must differ.</summary>
    public Task UpsertAsync(IReadOnlyCollection<DocumentWrite> documents, CancellationToken cancellationToken) =>
        StoreAsync(DocumentSql.Upsert, documents, cancellationToken);

    /// <summary>False when the stored document is not at <paramref name="version"/>, or there is none.</summary>
    public async Task<bool> ReplaceAsync(DocumentWrite document, string version, CancellationToken cancellationToken)
    {
        RequireStorable(document);
        if (!PostgresText.CanStore(version))
        {
            return false;
        }

        await using var command = OfKind(DocumentSql.Replace, document.DocType);
        AddText(command, "id", document.Id);
        AddText(command, "body", document.Body);
        AddText(command, "sort_key", document.SortKey);
        AddText(command, "new_version", document.Version);
        AddText(command, "version", version);
        command.Parameters.AddWithValue("data", NpgsqlDbType.Bytea, (object?)document.Data ?? DBNull.Value);
        command.Parameters.AddWithValue(
            "expires_at", NpgsqlDbType.TimestampTz, (object?)document.ExpiresAt?.ToUniversalTime() ?? DBNull.Value);
        return await command.ExecuteNonQueryAsync(cancellationToken) == 1;
    }

    /// <summary>Deletes it whatever its version. False when there is none.</summary>
    public async Task<bool> DeleteAsync(string id, CancellationToken cancellationToken)
    {
        if (!PostgresText.CanStore(id))
        {
            return false;
        }

        await using var command = Command(DocumentSql.Delete);
        AddText(command, "id", id);
        return await command.ExecuteNonQueryAsync(cancellationToken) == 1;
    }

    /// <summary>False when it is not at <paramref name="version"/>, or there is none.</summary>
    public async Task<bool> DeleteVersionAsync(string id, string version, CancellationToken cancellationToken)
    {
        if (!PostgresText.CanStore(id) || !PostgresText.CanStore(version))
        {
            return false;
        }

        await using var command = Command(DocumentSql.DeleteVersion);
        AddText(command, "id", id);
        AddText(command, "version", version);
        return await command.ExecuteNonQueryAsync(cancellationToken) == 1;
    }

    /// <summary>Deletes those of the ids that there are, expired ones too.</summary>
    public async Task DeleteManyAsync(IEnumerable<string> ids, CancellationToken cancellationToken)
    {
        await using var command = Command(DocumentSql.DeleteMany);
        AddIds(command, "ids", ids);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>Deletes all of one kind, expired ones too, and returns the ids of those that had not expired.</summary>
    public async Task<List<string>> DeleteKindAsync(string docType, CancellationToken cancellationToken)
    {
        await using var command = OfKind(DocumentSql.DeleteKind, docType);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var ids = new List<string>();
        while (await reader.ReadAsync(cancellationToken))
        {
            ids.Add(reader.GetString(0));
        }

        return ids;
    }

    private async Task<int> StoreAsync(string sql, IReadOnlyCollection<DocumentWrite> documents, CancellationToken cancellationToken)
    {
        if (documents.Count == 0)
        {
            return 0;
        }

        foreach (var document in documents)
        {
            RequireStorable(document);
        }

        await using var command = Command(sql);
        AddTexts("ids", d => d.Id);
        AddTexts("doc_types", d => d.DocType);
        AddTexts("bodies", d => d.Body);
        AddTexts("sort_keys", d => d.SortKey);
        AddTexts("versions", d => d.Version);
        command.Parameters.AddWithValue("data", NpgsqlDbType.Array | NpgsqlDbType.Bytea, documents.Select(d => d.Data).ToArray());
        command.Parameters.AddWithValue(
            "expires_at", NpgsqlDbType.Array | NpgsqlDbType.TimestampTz, documents.Select(d => d.ExpiresAt?.ToUniversalTime()).ToArray());
        return await command.ExecuteNonQueryAsync(cancellationToken);

        void AddTexts(string name, Func<DocumentWrite, string> value) =>
            command.Parameters.AddWithValue(name, NpgsqlDbType.Array | NpgsqlDbType.Text, documents.Select(value).ToArray());
    }

    /// <summary>The body needs no check: the serializer writes both of these as an escape or not at all.</summary>
    private static void RequireStorable(DocumentWrite document)
    {
        if (document.Id.Length == 0 || !PostgresText.CanStore(document.Id) || !PostgresText.CanStore(document.SortKey))
        {
            throw new ArgumentException("The document's id or sort key cannot be stored.", nameof(document));
        }
    }
}
