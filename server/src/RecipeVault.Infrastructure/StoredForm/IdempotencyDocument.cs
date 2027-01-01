using RecipeVault.Application.Idempotency;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>A key record as stored: the record plus <c>docType</c> and <c>ttl</c> (seconds).</summary>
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
