using System.Text.Json;
using RecipeVault.Application.Idempotency;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Idempotency-Key records in PostgreSQL, each in its user's partition, in the same form as in Cosmos DB
/// (<see cref="IdempotencyDocument"/>). A record ends <see cref="IdempotencyRecord.Retention"/> after its last
/// write; from then on nothing here sees it and a new one takes its place, purged or not. Of two attempts that
/// create one at once, the second waits for the first and then gets null.
/// </summary>
internal sealed class PostgresIdempotencyStore(PostgresDatabase database) : IIdempotencyStore, IIdempotencyEraser
{
    public async Task<string?> TryCreateAsync(IdempotencyRecord record, CancellationToken cancellationToken)
    {
        var document = Write(record);
        return await database.WriteAsync(record.UserId, (documents, token) => documents.InsertAsync(document, token), cancellationToken)
            ? document.Version
            : null;
    }

    public async Task<VersionedIdempotencyRecord?> GetAsync(string userId, string id, CancellationToken cancellationToken)
    {
        RequireRecordId(id);
        var row = await database.ReadAsync(userId, (documents, token) => documents.FindAsync(id, token), cancellationToken);
        return row is null ? null : new VersionedIdempotencyRecord(Parse(row), row.Version);
    }

    public async Task<string?> TryReplaceAsync(IdempotencyRecord record, string version, CancellationToken cancellationToken)
    {
        var document = Write(record);
        return await database.WriteAsync(
            record.UserId, (documents, token) => documents.ReplaceAsync(document, version, token), cancellationToken)
            ? document.Version
            : null;
    }

    public async Task ReleaseAsync(string userId, string id, string version, CancellationToken cancellationToken)
    {
        RequireRecordId(id);

        // False is fine: another attempt took the record over, or it is gone, so it is not ours to delete.
        _ = await database.WriteAsync(userId, (documents, token) => documents.DeleteVersionAsync(id, version, token), cancellationToken);
    }

    /// <summary>In one transaction, because these are a few hundred bytes each. Expired ones go too and are not counted.</summary>
    public Task<int> DeleteAllRecordsAsync(string userId, CancellationToken cancellationToken) =>
        database.WriteAsync(
            userId,
            async (documents, token) => (await documents.DeleteKindAsync(IdempotencyDocument.IdempotencyDocType, token)).Count,
            cancellationToken);

    private static DocumentWrite Write(IdempotencyRecord record)
    {
        RequireRecordId(record.Id);
        return new DocumentWrite(
            record.Id,
            IdempotencyDocument.IdempotencyDocType,
            JsonSerializer.Serialize(IdempotencyDocument.From(record), RecipeJson.Options),
            ExpiresAt: record.UpdatedAt + IdempotencyRecord.Retention);
    }

    private static IdempotencyRecord Parse(DocumentRow row) =>
        JsonSerializer.Deserialize<IdempotencyDocument>(row.Body, RecipeJson.Options)?.ToRecord()
        ?? throw new InvalidDataException("PostgreSQL returned an empty key record.");

    /// <summary>Keeps this store to key records: it must never write over, or delete, a recipe.</summary>
    private static void RequireRecordId(string id)
    {
        if (!id.StartsWith(IdempotencyKey.RecordIdPrefix, StringComparison.Ordinal))
        {
            throw new ArgumentException("Not an idempotency key record id.", nameof(id));
        }
    }
}
