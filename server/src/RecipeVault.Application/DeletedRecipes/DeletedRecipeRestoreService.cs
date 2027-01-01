using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.DeletedRecipes;

/// <summary>
/// Puts a kept recipe back, the part of <see cref="DeletedRecipeService"/> that decides under which id and
/// whether there is room.
/// </summary>
internal sealed class DeletedRecipeRestoreService(
    IDeletedRecipeStore deletedRecipes,
    IRecipeRepository recipes,
    RecipeSharingService sharing,
    RecipePhotoService photos,
    IRecipePhotoStore photoStore,
    PublicationRemovalService publications,
    TimeProvider clock)
{
    /// <summary>Each lost round means that another request changed something, so a few are plenty.</summary>
    private const int MaxAttempts = 3;

    /// <summary>
    /// Puts the recipe back as it was, with its picture: under its old id, or under a new one when another
    /// recipe has that by now. Its old links and its public copy stay dead. The same restore again gets the
    /// same answer and never makes a second recipe. Throws <see cref="RecipeStoreException"/> (a 503, try
    /// again) if other requests keep getting in between.
    /// </summary>
    public async Task<RestoreResult> RestoreAsync(string userId, string deletedId, CancellationToken cancellationToken)
    {
        if (!DeletedRecipeId.IsValid(deletedId))
        {
            return RestoreResult.NotFound;
        }

        var oldIdTaken = false;
        for (var attempt = 0; attempt < MaxAttempts; attempt++)
        {
            var found = await deletedRecipes.FindAsync(userId, deletedId, cancellationToken);
            if (found?.RestoredAs is { } restored)
            {
                return await RestoredBeforeAsync(userId, restored, cancellationToken);
            }

            if (found is not { Entry: { } entry, Content: { } content }
                || DeletedRecipeService.DaysLeft(entry, clock.GetUtcNow()) == 0)
            {
                return RestoreResult.NotFound;
            }

            oldIdTaken = oldIdTaken || await recipes.GetForUpdateAsync(userId, entry.RecipeId, cancellationToken) is not null;
            if (!oldIdTaken)
            {
                await EndWhatIsLeftAsync(userId, entry.RecipeId, cancellationToken);
            }

            var asId = oldIdTaken ? DeletedRecipeId.NewRecipeId(deletedId) : entry.RecipeId;
            if (await RefusalAsync(userId, content, asId, cancellationToken) is { } refusal)
            {
                // The same restore at the same moment may just have taken the last place, for this very recipe.
                return await deletedRecipes.FindAsync(userId, deletedId, cancellationToken) is { RestoredAs: { } meanwhile }
                    ? await RestoredBeforeAsync(userId, meanwhile, cancellationToken)
                    : refusal;
            }

            var outcome = await deletedRecipes.TryRestoreAsync(userId, deletedId, found, asId, cancellationToken);
            switch (outcome.Status)
            {
                case RestoreStatus.Restored:
                    return RestoreResult.Ok(outcome.Recipe!.Recipe, outcome.Recipe.Version, newId: asId != entry.RecipeId);
                case RestoreStatus.IdTaken:
                    oldIdTaken = true;
                    break;
            }
        }

        throw new RecipeStoreException(
            RecipeStoreFailureKind.Unavailable,
            retryAfter: null,
            activityId: null,
            new InvalidOperationException("Other requests kept changing the deleted recipe."));
    }

    private async Task<RestoreResult> RestoredBeforeAsync(string userId, RestoredRecipe restored, CancellationToken cancellationToken) =>
        await recipes.GetForUpdateAsync(userId, restored.RecipeId, cancellationToken) is { } current
            ? RestoreResult.Ok(current.Recipe, current.Version, restored.NewId)
            : RestoreResult.NotFound;

    /// <summary>
    /// Ends what a delete that failed half-way left of the old recipe id, before a recipe has that id again.
    /// A link is bound to the time the recipe was created (<see cref="RecipeShare.RecipeCreatedAt"/>), and a
    /// restore brings that time back, so a record left behind would make the old link work again. Not for an
    /// id that another recipe has by now: those links are that recipe's.
    /// </summary>
    private async Task EndWhatIsLeftAsync(string userId, string recipeId, CancellationToken cancellationToken)
    {
        await sharing.TurnOffAsync(userId, recipeId, cancellationToken);
        await publications.RemoveAsync(userId, recipeId, cancellationToken);

        // A picture left behind would be in the way of the one that comes back.
        await photos.RemoveStaleAsync(userId, recipeId, cancellationToken);
    }

    /// <summary>Why there is no room for it; null when there is.</summary>
    private async Task<RestoreResult?> RefusalAsync(
        string userId, DeletedRecipeContent content, string asId, CancellationToken cancellationToken)
    {
        Recipe[] saving = [content.Recipe with { Id = asId }];
        if (await RecipeLimit.RefusalAsync(recipes, userId, saving, adding: 1, cancellationToken) is { } error)
        {
            return RestoreResult.LimitReached(
                error == RecipeLimit.LimitReachedMessage ? RestoreLimit.Recipes : RestoreLimit.Storage, error);
        }

        return content.HasPhoto && await photoStore.CountAsync(userId, cancellationToken) >= RecipePhotoService.MaxPhotosPerUser
            ? RestoreResult.LimitReached(RestoreLimit.Photos, RecipePhotoService.LimitReachedMessage)
            : null;
    }
}
