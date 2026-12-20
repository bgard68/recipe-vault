using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Idempotency;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Idempotency-Key records in the recipes container, each in its user's partition. A record has a
/// <c>docType</c> (recipes do not), so the recipe list never returns one, and an <c>idem-</c> id
/// (<see cref="ReservedIds"/>), so no recipe route can touch one. Its <c>ttl</c> makes Cosmos DB
/// delete it <see cref="IdempotencyRecord.Retention"/> after its last write; that needs TTL on
/// for the container (<c>defaultTtl: -1</c>, which expires nothing without a per-item ttl).
/// Writes use the stream API, where "exists", "changed" and "gone" are status codes rather than
/// exceptions; any other failure throws <see cref="CosmosException"/> for the global handler.
/// </summary>
public sealed class CosmosIdempotencyStore(Container container) : IIdempotencyStore
{
    public async Task<string?> TryCreateAsync(IdempotencyRecord record, CancellationToken cancellationToken)
    {
        using var body = Serialize(record);
        using var response = await container.CreateItemStreamAsync(body, new PartitionKey(record.UserId), cancellationToken: cancellationToken);
        if (response.StatusCode == HttpStatusCode.Conflict)
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        return response.Headers.ETag ?? throw new InvalidDataException("Cosmos DB created a key record without returning an ETag.");
    }

    public async Task<VersionedIdempotencyRecord?> GetAsync(string userId, string id, CancellationToken cancellationToken)
    {
        RequireRecordId(id);
        using var response = await container.ReadItemStreamAsync(id, new PartitionKey(userId), cancellationToken: cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        var document = await JsonSerializer.DeserializeAsync<IdempotencyDocument>(response.Content, RecipeJson.Options, cancellationToken)
            ?? throw new InvalidDataException("Cosmos DB returned an empty key record.");
        var etag = response.Headers.ETag ?? throw new InvalidDataException("Cosmos DB returned a key record without an ETag.");
        return new VersionedIdempotencyRecord(document.ToRecord(), etag);
    }

    public async Task<string?> TryReplaceAsync(IdempotencyRecord record, string version, CancellationToken cancellationToken)
    {
        using var body = Serialize(record);
        var options = new ItemRequestOptions { IfMatchEtag = version };
        using var response = await container.ReplaceItemStreamAsync(body, record.Id, new PartitionKey(record.UserId), options, cancellationToken);
        if (response.StatusCode is HttpStatusCode.PreconditionFailed or HttpStatusCode.NotFound)
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        return response.Headers.ETag ?? throw new InvalidDataException("Cosmos DB replaced a key record without returning an ETag.");
    }

    public async Task ReleaseAsync(string userId, string id, string version, CancellationToken cancellationToken)
    {
        RequireRecordId(id);
        var options = new ItemRequestOptions { IfMatchEtag = version };
        using var response = await container.DeleteItemStreamAsync(id, new PartitionKey(userId), options, cancellationToken);

        // Changed (412: another attempt took it over) or gone (404) are fine: the record is not ours to delete.
        if (response.StatusCode is not (HttpStatusCode.PreconditionFailed or HttpStatusCode.NotFound))
        {
            response.EnsureSuccessStatusCode();
        }
    }

    private static MemoryStream Serialize(IdempotencyRecord record)
    {
        RequireRecordId(record.Id);
        return new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(IdempotencyDocument.From(record), RecipeJson.Options));
    }

    /// <summary>Keeps this store to key records: it must never write over, or delete, a recipe.</summary>
    private static void RequireRecordId(string id)
    {
        if (!id.StartsWith(IdempotencyKey.RecordIdPrefix, StringComparison.Ordinal))
        {
            throw new ArgumentException("Not an idempotency key record id.", nameof(id));
        }
    }
}

/// <summary>A key record as stored in Cosmos DB: the record plus <c>docType</c> and <c>ttl</c> (seconds).</summary>
internal sealed record IdempotencyDocument(
    string Id,
    string UserId,
    string DocType,
    int Ttl,
    string Operation,
    string RequestHash,
    string Status,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    int? ResponseStatus,
    IReadOnlyList<string>? RecipeIds)
{
    public const string IdempotencyDocType = "idempotency";

    public static int TtlSeconds => (int)IdempotencyRecord.Retention.TotalSeconds;

    public static IdempotencyDocument From(IdempotencyRecord r) => new(
        r.Id, r.UserId, IdempotencyDocType, TtlSeconds, r.Operation, r.RequestHash, r.Status, r.CreatedAt, r.UpdatedAt, r.ResponseStatus, r.RecipeIds);

    public IdempotencyRecord ToRecord() =>
        new(Id, UserId, Operation, RequestHash, Status, CreatedAt, UpdatedAt, ResponseStatus, RecipeIds);
}
