using RecipeVault.Application.Recipes;

namespace RecipeVault.Application.Publishing;

/// <summary>
/// What the owner decides about the recipes that come with the app: which of their own stands for one, and
/// which are turned off. Who may do so is decided before this is called; every call takes that user's id.
/// </summary>
public sealed class BuiltInLinkService(
    IBuiltInLinkStore store, IRecipeRepository recipes, PublicationRemovalService removal, PublicRecipeCache cache)
{
    public const string StandsForAnotherMessage = "This recipe already stands for another one of the app's recipes.";
    public const string HasAnotherCopyMessage = "Another recipe of yours already stands for this one of the app's.";

    private readonly BuiltInLinkDocument _links = new(store, cache);

    /// <summary>The links by the id of the app's recipe. A link may name a recipe that is gone.</summary>
    public Task<IReadOnlyDictionary<string, BuiltInLink>> ListAsync(string userId, CancellationToken cancellationToken) =>
        _links.ReadAsync(userId, cancellationToken);

    /// <summary>
    /// Makes all the changes or none, and returns all links. Turning a recipe off is that one write: from
    /// then on nobody sees it. What is public of it is ended afterwards, so that it also stays away under a
    /// version of the app that knows no links. If that fails, the same request again finishes it.
    /// </summary>
    /// <returns>
    /// Invalid, NotFound when a recipe named is not the user's, or Conflict when a link would not be one to one.
    /// </returns>
    public async Task<RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>> ChangeAsync(
        string userId, IReadOnlyList<BuiltInLinkChange> changes, CancellationToken cancellationToken)
    {
        if (!BuiltInLinkRules.AreValid(changes))
        {
            return RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>.Invalid(BuiltInLinkRules.InvalidChangesMessage);
        }

        if (!await HasAllAsync(userId, changes, cancellationToken))
        {
            return RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>.NotFound();
        }

        var result = await _links.ChangeAsync(userId, current => MergeAsync(userId, current, changes, cancellationToken), cancellationToken);
        if (result.Status == RecipeResultStatus.Ok)
        {
            // Not cancelled with the request, and never a 429: the links are already saved.
            await CleanUpAfterDelete.RunAsync(deleted: true, () => EndHiddenAsync(userId, changes));
        }

        return result;
    }

    private async Task<bool> HasAllAsync(string userId, IReadOnlyList<BuiltInLinkChange> changes, CancellationToken cancellationToken)
    {
        var named = changes
            .SelectMany(c => c.RecipeId is { } recipeId ? c.KeepBoth.Append(recipeId) : c.KeepBoth)
            .Distinct(StringComparer.Ordinal);
        foreach (var some in named.Chunk(RecipeService.MaxImportCount))
        {
            if ((await recipes.GetManyAsync(userId, some, cancellationToken)).Count < some.Length)
            {
                return false;
            }
        }

        return true;
    }

    private async Task<RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>> MergeAsync(
        string userId,
        IReadOnlyDictionary<string, BuiltInLink> current,
        IReadOnlyList<BuiltInLinkChange> changes,
        CancellationToken cancellationToken)
    {
        var merged = new Dictionary<string, BuiltInLink>(current, StringComparer.Ordinal);
        foreach (var change in changes)
        {
            if (change.ApplyTo(current.GetValueOrDefault(change.BuiltInId)) is { } link)
            {
                merged[change.BuiltInId] = link;
            }
            else
            {
                merged.Remove(change.BuiltInId);
            }
        }

        if (await RefusalAsync(userId, current, merged, changes, cancellationToken) is { } refusal)
        {
            return refusal;
        }

        // An "off" whose second step failed left the recipe public, and only the link keeps it out of the
        // demo. So it goes before the link does.
        foreach (var change in changes)
        {
            if (current.GetValueOrDefault(change.BuiltInId) is { Hidden: true, RecipeId: { } before }
                && merged.GetValueOrDefault(change.BuiltInId)?.RecipeId != before)
            {
                await removal.RemoveFromDemoAsync(userId, before, cancellationToken);
            }
        }

        return RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>.Ok(merged);
    }

    /// <summary>Why the merged links cannot be saved; null when they can.</summary>
    private async Task<RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>?> RefusalAsync(
        string userId,
        IReadOnlyDictionary<string, BuiltInLink> current,
        IReadOnlyDictionary<string, BuiltInLink> merged,
        IReadOnlyList<BuiltInLinkChange> changes,
        CancellationToken cancellationToken)
    {
        if (merged.Count > BuiltInLinkRules.MaxLinks)
        {
            return RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>.Invalid(BuiltInLinkRules.TooManyLinksMessage);
        }

        if (merged.Values.Any(link => link.KeepBoth.Count > BuiltInLinkRules.MaxKeepBoth))
        {
            return RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>.Invalid(BuiltInLinkRules.TooManyKeptMessage);
        }

        foreach (var (builtInId, recipeId) in changes.Where(c => c.RecipeId is not null).Select(c => (c.BuiltInId, c.RecipeId!)))
        {
            if (merged.Any(entry => entry.Key != builtInId && entry.Value.RecipeId == recipeId))
            {
                return RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>.Conflict(StandsForAnotherMessage);
            }

            // Looked for by itself: an incomplete list would be no proof that the other copy is gone.
            if (current.GetValueOrDefault(builtInId)?.RecipeId is { } before
                && before != recipeId
                && await recipes.GetForUpdateAsync(userId, before, cancellationToken) is not null)
            {
                return RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>.Conflict(HasAnotherCopyMessage);
            }
        }

        return null;
    }

    /// <summary>
    /// Only for those turned off now, or linked to one that is off: for any other change, a recipe turned on
    /// again at the same moment would be taken out for no reason. The links are read again for the same
    /// reason: a slow "off" must not take out what a later "on" has put in.
    /// </summary>
    private async Task EndHiddenAsync(string userId, IReadOnlyList<BuiltInLinkChange> changes)
    {
        var mayBeHidden = changes.Where(c => c.Hidden == true || c.RecipeId is not null).ToList();
        if (mayBeHidden.Count == 0)
        {
            return;
        }

        var links = await _links.ReadAsync(userId, CancellationToken.None);
        foreach (var change in mayBeHidden)
        {
            if (links.GetValueOrDefault(change.BuiltInId) is { Hidden: true, RecipeId: { } recipeId })
            {
                await removal.RemoveFromDemoAsync(userId, recipeId, CancellationToken.None);
            }
        }
    }
}
