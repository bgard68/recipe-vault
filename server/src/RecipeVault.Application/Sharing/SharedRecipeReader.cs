using RecipeVault.Application.Recipes;

namespace RecipeVault.Application.Sharing;

/// <summary>
/// Opens a shared link, for anyone who has it: no signed-in user is needed. Every reason a link does
/// not work gives the same null, so a caller cannot tell them apart.
/// </summary>
/// <param name="recipes">The recipes.</param>
/// <param name="shares">The links.</param>
/// <param name="filter">Refuses made-up links without a read; null asks the store about each.</param>
public sealed class SharedRecipeReader(IRecipeRepository recipes, IRecipeShareStore shares, ShareLinkFilter? filter = null)
{
    private readonly ShareLinkFilter _filter = filter ?? new ShareLinkFilter();

    /// <summary>
    /// The recipe behind the token, or null. Costs no read for a malformed token, one for an unknown
    /// one unless the filter refuses it, and four point reads for a link that works.
    /// </summary>
    public async Task<SharedRecipe?> ReadAsync(string? token, CancellationToken cancellationToken)
    {
        if (!ShareToken.IsWellFormed(token))
        {
            return null;
        }

        var hash = ShareToken.Hash(token!);
        if (!await _filter.MayExistAsync(hash, cancellationToken))
        {
            return null;
        }

        if (await shares.GetLookupAsync(hash, cancellationToken) is not { } lookup)
        {
            _filter.Forget(hash);
            return null;
        }

        if (await CurrentShareAsync(lookup, hash, cancellationToken) is null
            || await recipes.GetForUpdateAsync(lookup.UserId, lookup.RecipeId, cancellationToken) is not { } found)
        {
            return null;
        }

        // Asked again after the recipe was read: if the owner turned the link off (or replaced it)
        // while this ran, the text just read may be newer than that, and must not be shown.
        var share = await CurrentShareAsync(lookup, hash, cancellationToken);
        return share is not null && share.RecipeCreatedAt == found.Recipe.CreatedAt ? SharedRecipe.From(found.Recipe) : null;
    }

    /// <summary>The owner's share record, if it is for this very link.</summary>
    private async Task<RecipeShare?> CurrentShareAsync(ShareLookup lookup, string hash, CancellationToken cancellationToken)
    {
        var current = await shares.GetAsync(lookup.UserId, lookup.RecipeId, cancellationToken);
        return current is not null && ShareToken.HashesMatch(current.Share.TokenHash, hash) ? current.Share : null;
    }
}
