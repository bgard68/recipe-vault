using RecipeVault.Application.Recipes;

namespace RecipeVault.Application.Sharing;

public enum ShareLinkStatus
{
    Created,
    NotFound,

    /// <summary>Another request replaced or ended the sharing at the same moment; this link does not work.</summary>
    Conflict,
}

/// <summary>
/// The outcome of turning sharing on. A class and not a record, so that printing it can never
/// print the token.
/// </summary>
public sealed class ShareLinkResult
{
    private ShareLinkResult(ShareLinkStatus status, string? token)
    {
        Status = status;
        Token = token;
    }

    public ShareLinkStatus Status { get; }

    /// <summary>The link's token, only when <see cref="ShareLinkStatus.Created"/>. It cannot be read again.</summary>
    public string? Token { get; }

    internal static ShareLinkResult Created(string token) => new(ShareLinkStatus.Created, token);

    internal static ShareLinkResult NotFound { get; } = new(ShareLinkStatus.NotFound, null);

    internal static ShareLinkResult Conflict { get; } = new(ShareLinkStatus.Conflict, null);
}

/// <summary>
/// Turning a recipe's link on and off. Every call takes the signed-in user's id and reads and
/// writes only that user's records.
/// <para>
/// A link works only while its lookup exists and the owner's share record holds its hash
/// (<see cref="SharedRecipeReader"/>). The two cannot change in one step, so this keeps one rule:
/// every permanent lookup is named by its owner's record. To keep it,
/// (1) a new lookup starts as pending, which the store deletes by itself after an hour;
/// (2) it is made permanent only after the record names it, by a write that cannot create it; and
/// (3) a lookup is deleted before its record is replaced or deleted, by a write conditional on the
/// version read. A failure at any step therefore leaves either a dead link that the record still
/// names, so a repeat finishes the job, or a pending lookup that expires. Turning off stops the link
/// at its first write. A replace stops the old link just before it changes the record, so a replace
/// that fails earlier leaves the old link working.
/// </para>
/// </summary>
/// <param name="recipes">The recipes.</param>
/// <param name="shares">The links.</param>
/// <param name="filter">Told of every new link, or it would refuse it as made up.</param>
public sealed class RecipeSharingService(IRecipeRepository recipes, IRecipeShareStore shares, ShareLinkFilter? filter = null)
{
    public const string ConflictMessage =
        "Sharing for this recipe was changed at the same time by another request. Please try again.";

    /// <summary>Each lost attempt means another request changed the record, so a few are plenty.</summary>
    private const int MaxAttempts = 5;

    /// <summary>
    /// Whether the user's recipe is shared. False for a recipe that is not the user's, exactly as
    /// for one that does not exist, and for a record left from a recipe that is gone.
    /// </summary>
    public async Task<bool> IsSharedAsync(string userId, string recipeId, CancellationToken cancellationToken)
    {
        return await shares.GetAsync(userId, recipeId, cancellationToken) is { } current
            && await IsForCurrentRecipeAsync(current.Share, cancellationToken);
    }

    /// <summary>Makes a new link for the user's recipe. An earlier link stops working.</summary>
    public async Task<ShareLinkResult> TurnOnAsync(string userId, string recipeId, CancellationToken cancellationToken)
    {
        if (await recipes.GetForUpdateAsync(userId, recipeId, cancellationToken) is not { } found)
        {
            return ShareLinkResult.NotFound;
        }

        var token = ShareToken.New();
        var share = new RecipeShare(userId, recipeId, ShareToken.Hash(token), found.Recipe.CreatedAt);
        var lookup = new ShareLookup(share.TokenHash, userId, recipeId);
        await shares.AddPendingLookupAsync(lookup, cancellationToken);
        if (!await TryMakeCurrentAsync(share, cancellationToken))
        {
            await shares.DeleteLookupAsync(share.TokenHash, cancellationToken);
            return ShareLinkResult.Conflict;
        }

        // A delete of the recipe removes the share record after the recipe. One that ran before the
        // record was written found no record, so look again and clean up here.
        var after = await recipes.GetForUpdateAsync(userId, recipeId, cancellationToken);
        if (after?.Recipe.CreatedAt != share.RecipeCreatedAt)
        {
            await TurnOffAsync(userId, recipeId, cancellationToken);
            return after is null ? ShareLinkResult.NotFound : ShareLinkResult.Conflict;
        }

        if (!await shares.ConfirmLookupAsync(lookup, cancellationToken))
        {
            return ShareLinkResult.Conflict;
        }

        // Before anybody gets the link, so that nobody can open it before this is known.
        filter?.LinkMade();
        return ShareLinkResult.Created(token);
    }

    /// <summary>
    /// Ends the sharing; also fine when there was none. When this returns, the link is dead and its
    /// records are gone. Throws <see cref="RecipeStoreException"/> (a 503, try again) if other
    /// requests keep turning sharing on, rather than report "off" when it may not be.
    /// </summary>
    public async Task TurnOffAsync(string userId, string recipeId, CancellationToken cancellationToken)
    {
        if (!await TryRemoveAsync(userId, recipeId, onlyIfStale: false, cancellationToken))
        {
            throw KeptChanging();
        }
    }

    /// <summary>
    /// Removes what is left of the sharing of the given recipes where it was for an earlier recipe
    /// under the same id, as after a samples reset. A link made for the recipe that is there now
    /// keeps working. One read when the user shares none of them.
    /// </summary>
    public async Task RemoveStaleAsync(string userId, IReadOnlyCollection<string> recipeIds, CancellationToken cancellationToken)
    {
        var shared = await shares.ListRecipeIdsAsync(userId, cancellationToken);
        foreach (var recipeId in shared.Intersect(recipeIds, StringComparer.Ordinal))
        {
            if (!await TryRemoveAsync(userId, recipeId, onlyIfStale: true, cancellationToken))
            {
                throw KeptChanging();
            }
        }
    }

    /// <summary>
    /// Ends the sharing of every recipe the user has shared. Returns only once a look at the store
    /// finds none, so a link made while this runs is ended too; one whose record is saved after that
    /// last look counts as made afterwards. Not atomic: a store failure part-way leaves the links
    /// not reached yet working, and the same call again finishes. Throws
    /// <see cref="RecipeStoreException"/> (a 503, try again) if other requests keep turning sharing on.
    /// </summary>
    public async Task TurnOffAllAsync(string userId, CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < MaxAttempts; attempt++)
        {
            var shared = await shares.ListRecipeIdsAsync(userId, cancellationToken);
            if (shared.Count == 0)
            {
                return;
            }

            foreach (var recipeId in shared)
            {
                // One that keeps changing must not keep the others alive: the next look finds it again.
                _ = await TryRemoveAsync(userId, recipeId, onlyIfStale: false, cancellationToken);
            }
        }

        throw KeptChanging();
    }

    /// <summary>
    /// Whether the record is for the recipe stored now. Read the record before calling this: one that does
    /// not match is stale for good. Only a restore gives a recipe its old creation time back, and that ends
    /// the links left under the id first (DeletedRecipeRestoreService).
    /// </summary>
    private async Task<bool> IsForCurrentRecipeAsync(RecipeShare share, CancellationToken cancellationToken)
    {
        var found = await recipes.GetForUpdateAsync(share.UserId, share.RecipeId, cancellationToken);
        return found is not null && found.Recipe.CreatedAt == share.RecipeCreatedAt;
    }

    /// <summary>
    /// Deletes the lookup and then the record, and starts again if the record changed meanwhile.
    /// With <paramref name="onlyIfStale"/>, stops at a record that is for the recipe stored now.
    /// False when other requests changed the record every time.
    /// </summary>
    private async Task<bool> TryRemoveAsync(string userId, string recipeId, bool onlyIfStale, CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < MaxAttempts; attempt++)
        {
            if (await shares.GetAsync(userId, recipeId, cancellationToken) is not { } current
                || (onlyIfStale && await IsForCurrentRecipeAsync(current.Share, cancellationToken)))
            {
                return true;
            }

            await shares.DeleteLookupAsync(current.Share.TokenHash, cancellationToken);
            if (await shares.TryDeleteAsync(userId, recipeId, current.Version, cancellationToken))
            {
                return true;
            }
        }

        return false;
    }

    private static RecipeStoreException KeptChanging() => new(
        RecipeStoreFailureKind.Unavailable,
        retryAfter: null,
        activityId: null,
        new InvalidOperationException("Other requests kept changing the share record."));

    /// <summary>Deletes the lookup of the link this replaces, then puts <paramref name="share"/> in its record's place.</summary>
    private async Task<bool> TryMakeCurrentAsync(RecipeShare share, CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < MaxAttempts; attempt++)
        {
            var current = await shares.GetAsync(share.UserId, share.RecipeId, cancellationToken);
            if (current is not null)
            {
                if (ShareToken.HashesMatch(current.Share.TokenHash, share.TokenHash))
                {
                    // Our own write: its answer was lost and the store client's retry then saw "changed".
                    return true;
                }

                await shares.DeleteLookupAsync(current.Share.TokenHash, cancellationToken);
            }

            if (await shares.TrySaveAsync(share, current?.Version, cancellationToken))
            {
                return true;
            }
        }

        return false;
    }
}
