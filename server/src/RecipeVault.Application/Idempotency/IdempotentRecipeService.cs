using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Idempotency;

/// <summary>A keyed write's result, and whether it is a replay of an earlier attempt's result.</summary>
public sealed record IdempotentOutcome<T>(RecipeResult<T> Result, bool Replayed);

/// <summary>
/// Create and import with an <c>Idempotency-Key</c>, after the IETF draft "The Idempotency-Key
/// HTTP Header Field" (draft-ietf-httpapi-idempotency-key-header; an Internet-Draft, not an RFC).
/// Repeating a request with the same key never saves a second copy and answers with the first
/// result. Requests without a key do not come here and behave as before
/// (<see cref="RecipeService"/>).
/// <para>
/// How: the recipes get ids derived from the key (<see cref="IdempotencyKey.IdSequence"/>) and are
/// written create-only, so whatever happens to the key record, a repeat cannot write a copy --
/// the store refuses an id that exists. The key record (<see cref="IIdempotencyStore"/>) adds the
/// draft's behaviour on top: 422 for the key reused with another body, 409 while the first
/// attempt still runs, and a replay once it completed. The record is a separate write, not part
/// of the recipes' transactional batch: a batch holds at most 100 operations, and an import alone
/// can use all 100.
/// </para>
/// <para>
/// A replay returns the recipes as they are now (read by id), not a byte copy of the first
/// response: a copy of a large import's response (the body alone may be up to 1 MiB) could come
/// close to the store's 2 MB item limit (an estimate, not measured), and the current state is
/// what a client needs next anyway. A recipe
/// deleted since is left out of a replayed import, and a replayed create of a deleted recipe is 404.
/// </para>
/// <para>
/// The key record's protocol (claim, release, complete) is <see cref="IdempotencyKeyClaims"/>;
/// this class decides what to write and what to replay.
/// </para>
/// </summary>
public sealed class IdempotentRecipeService(IRecipeRepository repository, IIdempotencyStore store, TimeProvider clock)
{
    private readonly IdempotencyKeyClaims _claims = new(store, clock);

    public const string KeyReusedMessage =
        "This Idempotency-Key was already used for a different request. Send a new key for a new request.";

    public const string InProgressMessage =
        "A request with this Idempotency-Key is still being processed. Try again in a moment.";

    /// <summary>
    /// The HTTP status recorded for a completed create or import (both answer 201 Created). Kept in
    /// the record so a replay answers as the first attempt did.
    /// </summary>
    public const int CreatedStatus = 201;

    public async Task<IdempotentOutcome<Recipe>> CreateAsync(
        string userId,
        string key,
        RecipeInput input,
        CancellationToken cancellationToken)
    {
        var request = KeyedRequest.For(userId, IdempotentOperation.Create, key, input);

        // Validated before the key is touched: a refused body writes nothing, record included, so
        // the client can fix it and send it again under the same key.
        var draft = RecipeDrafts.ForCreate(input, userId, request.NewIds, clock.GetUtcNow());
        if (draft.Status != RecipeResultStatus.Ok)
        {
            return new(draft, Replayed: false);
        }

        var recipe = draft.Value!;
        var claim = await _claims.ClaimAsync(request, cancellationToken);
        switch (claim.Kind)
        {
            case ClaimKind.KeyReused:
                return new(RecipeResult<Recipe>.KeyReused(KeyReusedMessage), Replayed: false);
            case ClaimKind.InProgress:
                return new(RecipeResult<Recipe>.Conflict(InProgressMessage), Replayed: false);
            case ClaimKind.Completed:
                return await ReplayCreateAsync(userId, claim.Record.RecipeIds, cancellationToken);
        }

        var write = await WriteAsync(claim, [recipe], cancellationToken);
        if (write.LimitReached)
        {
            return new(RecipeResult<Recipe>.LimitReached(RecipeLimit.LimitReachedMessage), Replayed: false);
        }

        await _claims.CompleteAsync(claim, CreatedStatus, [recipe.Id]);
        if (write.Saved is not { } written)
        {
            // An earlier attempt saved this recipe and died before completing the record.
            return await ReplayCreateAsync(userId, [recipe.Id], cancellationToken);
        }

        var saved = written[0];
        return new(RecipeResult<Recipe>.Ok(saved.Recipe, saved.Version), Replayed: false);
    }

    public async Task<IdempotentOutcome<IReadOnlyList<Recipe>>> ImportAsync(
        string userId,
        string key,
        IReadOnlyList<RecipeInput?> inputs,
        CancellationToken cancellationToken)
    {
        var request = KeyedRequest.For(userId, IdempotentOperation.Import, key, inputs);
        var drafts = RecipeDrafts.ForImport(inputs, userId, request.NewIds, clock.GetUtcNow());
        if (drafts.Status != RecipeResultStatus.Ok)
        {
            return new(drafts, Replayed: false);
        }

        var toSave = drafts.Value!;
        var claim = await _claims.ClaimAsync(request, cancellationToken);
        switch (claim.Kind)
        {
            case ClaimKind.KeyReused:
                return new(RecipeResult<IReadOnlyList<Recipe>>.KeyReused(KeyReusedMessage), Replayed: false);
            case ClaimKind.InProgress:
                return new(RecipeResult<IReadOnlyList<Recipe>>.Conflict(InProgressMessage), Replayed: false);
            case ClaimKind.Completed:
                return await ReplayImportAsync(userId, claim.Record.RecipeIds, cancellationToken);
        }

        var ids = toSave.Select(r => r.Id).ToList();
        var write = await WriteAsync(claim, toSave, cancellationToken);
        if (write.LimitReached)
        {
            return new(RecipeResult<IReadOnlyList<Recipe>>.LimitReached(RecipeLimit.LimitReachedMessage), Replayed: false);
        }

        await _claims.CompleteAsync(claim, CreatedStatus, ids);
        if (write.Saved is not { } written)
        {
            // An earlier attempt saved this import (atomically: all of it) and died before
            // completing the record.
            return await ReplayImportAsync(userId, ids, cancellationToken);
        }

        return new(RecipeResult<IReadOnlyList<Recipe>>.Ok(written.Recipes(), written.VersionsById()), Replayed: false);
    }

    /// <summary>
    /// Saves the recipes create-only at their derived ids; <see cref="Write.Saved"/> is null when
    /// an earlier attempt already saved them. If the save fails (a store error, throttling, the
    /// client hanging up) the key is released, so an immediate retry runs again rather than
    /// waiting out the in-progress window; the failure itself propagates unchanged. If the save did
    /// commit before failing, the retry's create-only write finds the ids and replays.
    /// <para>
    /// The per-user cap is checked here, after the key is claimed, so a replay of a completed
    /// request (answered before this) is never refused by it. A request whose recipes an earlier
    /// attempt already saved is not refused either: those recipes are what the count is full of,
    /// and the write below finds them and replays. Refused, nothing is written and the key is
    /// released, so the same key can be sent again once the user has made room.
    /// </para>
    /// </summary>
    private async Task<Write> WriteAsync(
        Claim claim,
        IReadOnlyList<Recipe> recipes,
        CancellationToken cancellationToken)
    {
        var keepClaim = false;
        try
        {
            var userId = claim.Record.UserId;
            if (await RecipeLimit.WouldExceedAsync(repository, userId, recipes.Count, cancellationToken)
                && !await AnyAlreadySavedAsync(userId, recipes, cancellationToken))
            {
                return Write.OverLimit;
            }

            var written = recipes.Count == 0
                ? []
                : await repository.AddRangeIfAbsentAsync(userId, recipes, cancellationToken);
            keepClaim = true;
            return new Write(written, LimitReached: false);
        }
        finally
        {
            if (!keepClaim)
            {
                // Should the release itself fail, that error propagates in place of the save's
                // (the store is failing either way); see IdempotencyKeyClaims.ReleaseAsync.
                await _claims.ReleaseAsync(claim);
            }
        }
    }

    /// <summary>
    /// Whether an earlier attempt of this request saved its recipes. Its save was atomic, so one
    /// of the derived ids being there means all of them were saved (the user may have deleted some since).
    /// </summary>
    private async Task<bool> AnyAlreadySavedAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken) =>
        (await repository.GetManyAsync(userId, recipes.Select(r => r.Id).ToList(), cancellationToken)).Count > 0;

    /// <summary>
    /// What <see cref="WriteAsync"/> did: saved (<see cref="Saved"/>), found the recipes already
    /// saved (<see cref="Saved"/> null), or refused for the per-user cap (<see cref="LimitReached"/>).
    /// </summary>
    private sealed record Write(IReadOnlyList<VersionedRecipe>? Saved, bool LimitReached)
    {
        public static Write OverLimit { get; } = new(null, LimitReached: true);
    }

    private async Task<IdempotentOutcome<Recipe>> ReplayCreateAsync(
        string userId,
        IReadOnlyList<string>? recipeIds,
        CancellationToken cancellationToken)
    {
        var id = recipeIds is [var only] ? only : throw new InvalidDataException("A completed create key record must hold exactly one recipe id.");
        var current = await repository.GetForUpdateAsync(userId, id, cancellationToken);
        return current is null
            ? new(RecipeResult<Recipe>.NotFound(), Replayed: true)
            : new(RecipeResult<Recipe>.Ok(current.Recipe, current.Version), Replayed: true);
    }

    private async Task<IdempotentOutcome<IReadOnlyList<Recipe>>> ReplayImportAsync(
        string userId,
        IReadOnlyList<string>? recipeIds,
        CancellationToken cancellationToken)
    {
        var ids = recipeIds ?? throw new InvalidDataException("A completed import key record must hold its recipe ids.");
        var current = ids.Count == 0 ? [] : await repository.GetManyAsync(userId, ids, cancellationToken);
        return new(RecipeResult<IReadOnlyList<Recipe>>.Ok(current.Recipes(), current.VersionsById()), Replayed: true);
    }
}
