using RecipeVault.Application.Recipes;

namespace RecipeVault.Application.Idempotency;

/// <summary>
/// The key record's side of a keyed write (<see cref="IdempotentRecipeService"/>): claiming the
/// key for an attempt, releasing it when the attempt fails, and completing it once the recipes are
/// saved. It knows nothing of recipes beyond the ids a completed record holds; what to write and
/// how to replay stay with the service.
/// </summary>
internal sealed class IdempotencyKeyClaims(IIdempotencyStore store, TimeProvider clock)
{
    /// <summary>Rounds of "create the record, or read and act on the one there" before giving up with 409.</summary>
    private const int MaxClaimAttempts = 3;

    /// <summary>
    /// Takes the key for this attempt, or says why not. Creating the pending record is the normal
    /// path. When one exists: another body is <see cref="ClaimKind.KeyReused"/>; completed is a
    /// replay; pending and recent is <see cref="ClaimKind.InProgress"/>; pending for longer than
    /// <see cref="IdempotencyRecord.InProgressTimeout"/> (its attempt died) or past
    /// <see cref="IdempotencyRecord.Retention"/> is taken over with a compare-and-swap, so only one
    /// repeat can take it.
    /// </summary>
    public async Task<Claim> ClaimAsync(KeyedRequest request, CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < MaxClaimAttempts; attempt++)
        {
            var now = clock.GetUtcNow();
            var pending = request.PendingRecord(now);
            if (await store.TryCreateAsync(pending, cancellationToken) is { } created)
            {
                return Claim.Owned(pending, created);
            }

            var existing = await store.GetAsync(request.UserId, request.RecordId, cancellationToken);
            if (existing is null)
            {
                // Released by a failed attempt, or expired, between the create and this read.
                continue;
            }

            var record = existing.Record;

            // An expired record no longer binds the key (the store may not have purged it yet).
            if (!record.IsExpiredAt(now))
            {
                if (!string.Equals(record.RequestHash, request.RequestHash, StringComparison.Ordinal))
                {
                    return Claim.Of(ClaimKind.KeyReused);
                }

                if (record.IsCompleted)
                {
                    return Claim.Replay(record);
                }

                if (now - record.UpdatedAt < IdempotencyRecord.InProgressTimeout)
                {
                    return Claim.Of(ClaimKind.InProgress);
                }

                // Pending for too long: the attempt that wrote it died. Take it over and finish.
                pending = pending with { CreatedAt = record.CreatedAt };
            }

            if (await store.TryReplaceAsync(pending, existing.Version, cancellationToken) is { } replaced)
            {
                return Claim.Owned(pending, replaced);
            }

            // Another repeat changed the record first; look again.
        }

        return Claim.Of(ClaimKind.InProgress);
    }

    /// <summary>
    /// Gives the key back after a failed or refused attempt, so an immediate retry runs again
    /// rather than waiting out the in-progress window.
    /// </summary>
    // Not cancellable: the client may be gone, and the release is what lets its retry proceed.
    // Should the release itself fail, that error propagates to the caller (the store is failing
    // either way), and the record frees itself after IdempotencyRecord.InProgressTimeout.
    public Task ReleaseAsync(Claim claim) =>
        store.ReleaseAsync(claim.Record.UserId, claim.Record.Id, claim.Version, CancellationToken.None);

    /// <summary>
    /// Marks the key completed once the recipes are saved. False when the store was throttled or
    /// unavailable for this write, which leaves the record pending.
    /// </summary>
    // Takes no cancellation token on purpose: it runs after the recipes are saved, and a client
    // that hangs up at that point must not leave the record pending, or its retries would get
    // 409 until IdempotencyRecord.InProgressTimeout instead of a replay. Same as the release.
    public async Task<bool> CompleteAsync(Claim claim, int responseStatus, IReadOnlyList<string> recipeIds)
    {
        var completed = claim.Record with
        {
            Status = IdempotencyRecord.Completed,
            UpdatedAt = clock.GetUtcNow(),
            ResponseStatus = responseStatus,
            RecipeIds = recipeIds,
        };

        try
        {
            // Null only when a repeat took the record over after IdempotencyRecord.InProgressTimeout.
            // The recipes are saved either way, and that repeat finds them and completes the record
            // itself, so this attempt's answer stands and there is nothing more to do.
            _ = await store.TryReplaceAsync(completed, claim.Version, CancellationToken.None);
            return true;
        }
        catch (RecipeStoreException)
        {
            // The store throttled or could not take this one write, but the recipes are already
            // saved: failing the request would tell the client a save that happened did not. The
            // record stays pending, so a repeat gets 409 until IdempotencyRecord.InProgressTimeout,
            // then takes it over, finds the recipes and replays them. The one exception: if the user
            // has deleted the recipes by then, there is nothing to find, and that repeat saves them
            // again (a completed record would have answered that they are gone). Reported to the
            // caller, which passes it up to be logged. Any other exception is a bug and propagates.
            return false;
        }
    }
}

/// <summary>What one keyed request is: whose, which operation, its record id, fingerprint and ids.</summary>
internal sealed record KeyedRequest(
    string UserId,
    IdempotentOperation Operation,
    string RecordId,
    string RequestHash,
    Func<string> NewIds)
{
    public static KeyedRequest For<T>(string userId, IdempotentOperation operation, string key, T input)
    {
        if (!IdempotencyKey.IsValid(key))
        {
            // The HTTP layer refuses a bad key with 400 before calling; this guards other callers.
            throw new ArgumentException("The idempotency key is not in the accepted format.", nameof(key));
        }

        var hash = IdempotencyKey.RequestHash(input);
        return new(
            userId,
            operation,
            IdempotencyKey.RecordId(userId, operation, key),
            hash,
            IdempotencyKey.IdSequence(userId, operation, key, hash));
    }

    public IdempotencyRecord PendingRecord(DateTimeOffset now) => new(
        RecordId,
        UserId,
        IdempotencyKey.OperationName(Operation),
        RequestHash,
        IdempotencyRecord.Pending,
        CreatedAt: now,
        UpdatedAt: now);
}

internal enum ClaimKind
{
    Owned,
    KeyReused,
    InProgress,
    Completed,
}

/// <summary>
/// The outcome of <see cref="IdempotencyKeyClaims.ClaimAsync"/>: for <see cref="ClaimKind.Owned"/>
/// the record this attempt wrote and its version; for <see cref="ClaimKind.Completed"/> the record
/// to replay.
/// </summary>
internal sealed record Claim(ClaimKind Kind, IdempotencyRecord Record, string Version)
{
    private static readonly IdempotencyRecord None = new(
        string.Empty, string.Empty, string.Empty, string.Empty, string.Empty, default, default);

    public static Claim Owned(IdempotencyRecord record, string version) => new(ClaimKind.Owned, record, version);

    public static Claim Replay(IdempotencyRecord record) => new(ClaimKind.Completed, record, string.Empty);

    public static Claim Of(ClaimKind kind) => new(kind, None, string.Empty);
}
