namespace RecipeVault.Application.Idempotency;

/// <summary>
/// What is kept for one Idempotency-Key, in the user's own partition: never the key itself (see
/// <see cref="IdempotencyKey.RecordId"/>). <see cref="Status"/> is <see cref="Pending"/> while the
/// first attempt runs and <see cref="Completed"/> once its recipes are saved, when
/// <see cref="ResponseStatus"/> and <see cref="RecipeIds"/> say what to replay.
/// </summary>
public sealed record IdempotencyRecord(
    string Id,
    string UserId,
    string Operation,
    string RequestHash,
    string Status,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    int? ResponseStatus = null,
    IReadOnlyList<string>? RecipeIds = null)
{
    public const string Pending = "pending";

    public const string Completed = "completed";

    /// <summary>
    /// How long a key is remembered after its record was last written (the draft lets a server set
    /// and publish its expiry, section 2.3). In Cosmos DB this is the document's <c>ttl</c>.
    /// </summary>
    public static readonly TimeSpan Retention = TimeSpan.FromHours(24);

    /// <summary>
    /// How long a pending record means "the first attempt is still running" (409 to a repeat).
    /// Past this the first attempt is taken to have died, and a repeat takes the record over and
    /// finishes the work. Well beyond a request's life: Cosmos DB gives a batch at most 5 seconds.
    /// </summary>
    public static readonly TimeSpan InProgressTimeout = TimeSpan.FromSeconds(60);

    public bool IsCompleted => string.Equals(Status, Completed, StringComparison.Ordinal);

    public bool IsExpiredAt(DateTimeOffset now) => now - UpdatedAt >= Retention;
}

/// <summary>A key record with the store's version of it, for a compare-and-swap replace or delete.</summary>
public sealed record VersionedIdempotencyRecord(IdempotencyRecord Record, string Version);

/// <summary>
/// Where key records are kept. Every write is conditional, so two attempts of the same request
/// cannot both believe they own it: a create fails when the record exists, a replace or delete
/// fails when the record changed since it was read.
/// </summary>
public interface IIdempotencyStore
{
    /// <summary>Creates the record; its version, or null (nothing written) when a record with that id exists.</summary>
    Task<string?> TryCreateAsync(IdempotencyRecord record, CancellationToken cancellationToken);

    /// <summary>The record and its version; null when there is none (never written, released or expired).</summary>
    Task<VersionedIdempotencyRecord?> GetAsync(string userId, string id, CancellationToken cancellationToken);

    /// <summary>Replaces the record if it is still at <paramref name="version"/>; the new version, or null when it changed or is gone.</summary>
    Task<string?> TryReplaceAsync(IdempotencyRecord record, string version, CancellationToken cancellationToken);

    /// <summary>
    /// Deletes the record if it is still at <paramref name="version"/>, so a failed attempt does
    /// not hold the key. A record that changed or is already gone is left as it is.
    /// </summary>
    Task ReleaseAsync(string userId, string id, string version, CancellationToken cancellationToken);
}
