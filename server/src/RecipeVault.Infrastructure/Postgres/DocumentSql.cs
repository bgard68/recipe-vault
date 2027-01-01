namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Every statement on the documents of one partition. Constants, so no value can become part of one; each
/// names <c>@partition</c>, which <see cref="DocumentReader"/> sets and no caller can leave out.
/// </summary>
internal static class DocumentSql
{
    private const string Table = "recipevault.documents";

    private const string Columns = "id, doc_type, body, sort_key, version, expires_at";

    /// <summary>An expired document is gone, whether or not it has been purged.</summary>
    private const string Live = "(expires_at IS NULL OR expires_at > @now)";

    private const string One = "WHERE partition = @partition AND id = @id";

    private const string Kind = "WHERE partition = @partition AND doc_type = @doc_type";

    private const string NewestFirst = "ORDER BY sort_key DESC, id DESC";

    public const string Find = $"SELECT {Columns} FROM {Table} {One} AND {Live}";

    public const string Version = $"SELECT version FROM {Table} {One} AND {Live}";

    public const string FindWithData = $"SELECT {Columns}, data FROM {Table} {One} AND {Live}";

    public const string FindAlsoExpired = $"SELECT {Columns} FROM {Table} {One}";

    public const string FindMany = $"SELECT {Columns} FROM {Table} {Kind} AND id = ANY(@ids) AND {Live}";

    public const string List = $"SELECT {Columns} FROM {Table} {Kind} AND {Live} {NewestFirst}";

    public const string ListAlsoExpired = $"SELECT {Columns} FROM {Table} {Kind} {NewestFirst}";

    public const string FirstPage = $"SELECT {Columns} FROM {Table} {Kind} AND {Live} {NewestFirst} LIMIT @limit";

    public const string NextPage =
        $"SELECT {Columns} FROM {Table} {Kind} AND (sort_key, id) < (@after_key, @after_id) AND {Live} {NewestFirst} LIMIT @limit";

    public const string Count = $"SELECT count(*) FROM {Table} {Kind} AND {Live}";

    /// <summary>The size is known without reading the text itself, also of one that is stored compressed.</summary>
    public const string BodyBytes =
        $"SELECT coalesce(sum(octet_length(body)), 0)::bigint FROM {Table} {Kind} AND id <> ALL(@except_ids) AND {Live}";

    public const string Lock = $"SELECT {Columns} FROM {Table} {One} AND {Live} FOR UPDATE";

    public const string LockVersion = $"{Version} FOR UPDATE";

    /// <summary>
    /// As <see cref="Lock"/>, with no body when the document is at another version: then it stays in the
    /// database, whose traffic is counted. After a wait for somebody else's change PostgreSQL works out the
    /// columns again from what that one stored, so this compares with the version as it is under the lock.
    /// </summary>
    public const string LockAt =
        $"""
        SELECT id, doc_type, CASE WHEN version = @version THEN body END, sort_key, version, expires_at
        FROM {Table} {One} AND {Live} FOR UPDATE
        """;

    private const string InsertRows =
        $"""
        INSERT INTO {Table} AS stored (partition, id, doc_type, body, data, sort_key, version, updated_at, expires_at)
        SELECT @partition, n.id, n.doc_type, n.body, n.data, n.sort_key, n.version, @now, n.expires_at
        FROM unnest(@ids, @doc_types, @bodies, @data, @sort_keys, @versions, @expires_at)
            AS n (id, doc_type, body, data, sort_key, version, expires_at)
        ORDER BY n.id COLLATE "C"
        ON CONFLICT (partition, id) DO UPDATE SET
            doc_type = excluded.doc_type, body = excluded.body, data = excluded.data, sort_key = excluded.sort_key,
            version = excluded.version, updated_at = excluded.updated_at, expires_at = excluded.expires_at
        """;

    /// <summary>In the order of the ids, so that two of these wait for each other instead of blocking each other.</summary>
    public const string Upsert = InsertRows;

    /// <summary>Takes the place of an expired document, which would otherwise hold its id until the purge.</summary>
    public const string InsertMissing = $"{InsertRows} WHERE stored.expires_at <= @now";

    public const string Replace =
        $"""
        UPDATE {Table} SET
            doc_type = @doc_type, body = @body, data = @data, sort_key = @sort_key,
            version = @new_version, updated_at = @now, expires_at = @expires_at
        {One} AND version = @version AND {Live}
        """;

    public const string Delete = $"DELETE FROM {Table} {One} AND {Live}";

    public const string DeleteVersion = $"DELETE FROM {Table} {One} AND version = @version AND {Live}";

    public const string DeleteMany =
        $"""
        WITH locked AS MATERIALIZED (
            SELECT id FROM {Table} WHERE partition = @partition AND id = ANY(@ids) ORDER BY id FOR UPDATE)
        DELETE FROM {Table} USING locked WHERE partition = @partition AND documents.id = locked.id
        """;

    /// <summary>The expired ones too, but only those that were not are returned.</summary>
    public const string DeleteKind =
        $"""
        WITH locked AS MATERIALIZED (
            SELECT id FROM {Table} {Kind} ORDER BY id FOR UPDATE),
        gone AS (
            DELETE FROM {Table} USING locked WHERE partition = @partition AND documents.id = locked.id
            RETURNING documents.id, expires_at)
        SELECT id FROM gone WHERE {Live}
        """;
}
