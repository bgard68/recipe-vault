using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Photos;

/// <summary>
/// The user's own picture of a recipe. Every call takes the signed-in user's id and touches only that
/// user's recipes and pictures. Saving and removing change the recipe too (<see cref="Recipe.Photo"/>
/// and its time of change), so they give it a new version like any other edit.
/// </summary>
public sealed class RecipePhotoService(IRecipeRepository recipes, IRecipePhotoStore photos, TimeProvider clock)
{
    /// <summary>
    /// Most pictures one user can keep: 100 of at most <see cref="JpegPhoto.MaxBytes"/>. A soft cap like
    /// <see cref="RecipeLimit"/>: saves at the same moment can each see room for one more.
    /// </summary>
    public const int MaxPhotosPerUser = 100;

    public static readonly string LimitReachedMessage =
        $"You have reached the limit of {MaxPhotosPerUser} photos. Remove one to add another.";

    /// <summary>
    /// Saves the picture as the recipe's own, in the place of an earlier one. The same picture again
    /// changes nothing, so a request that is repeated because its answer was lost is safe.
    /// </summary>
    public async Task<RecipeResult<Recipe>> SaveAsync(string userId, string recipeId, JpegPhoto photo, CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < RecipeService.MaxUpdateAttempts; attempt++)
        {
            if (await recipes.GetForUpdateAsync(userId, recipeId, cancellationToken) is not { } current)
            {
                return RecipeResult<Recipe>.NotFound();
            }

            if (current.Recipe.Photo is null)
            {
                if (await photos.CountAsync(userId, cancellationToken) >= MaxPhotosPerUser)
                {
                    return RecipeResult<Recipe>.LimitReached(LimitReachedMessage);
                }
            }
            else if (current.Recipe.Photo == photo.Hash
                && (await photos.GetAsync(userId, recipeId, cancellationToken))?.Hash == photo.Hash)
            {
                return RecipeResult<Recipe>.Ok(current.Recipe, current.Version);
            }

            var outcome = await photos.TrySaveAsync(With(current.Recipe, photo.Hash), current.Version, photo, cancellationToken);
            if (ResultOf(outcome) is { } result)
            {
                return result;
            }
        }

        return RecipeResult<Recipe>.Conflict(RecipeService.ConcurrentUpdateMessage);
    }

    /// <summary>The recipe's picture; null when the user has no such recipe, or it has none.</summary>
    public async Task<StoredRecipePhoto?> FindAsync(string userId, string recipeId, CancellationToken cancellationToken)
    {
        // The recipe decides, so a picture left behind by a failure is never shown. The two are read
        // one after the other: when they do not match, one was replaced in between, so look again.
        for (var attempt = 0; attempt < RecipeService.MaxUpdateAttempts; attempt++)
        {
            var found = await recipes.GetForUpdateAsync(userId, recipeId, cancellationToken);
            if (found?.Recipe.Photo is not { } hash)
            {
                return null;
            }

            var photo = await photos.GetAsync(userId, recipeId, cancellationToken);
            if (photo?.Hash == hash)
            {
                return photo;
            }
        }

        return null;
    }

    /// <summary>Removes the picture and answers with the recipe, also when it had none.</summary>
    public async Task<RecipeResult<Recipe>> RemoveAsync(string userId, string recipeId, CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < RecipeService.MaxUpdateAttempts; attempt++)
        {
            if (await recipes.GetForUpdateAsync(userId, recipeId, cancellationToken) is not { } current)
            {
                return RecipeResult<Recipe>.NotFound();
            }

            if (current.Recipe.Photo is null)
            {
                await RemoveStaleAsync(userId, recipeId, cancellationToken);
                return RecipeResult<Recipe>.Ok(current.Recipe, current.Version);
            }

            var outcome = await photos.TryRemoveAsync(With(current.Recipe, photo: null), current.Version, cancellationToken);
            if (ResultOf(outcome) is { } result)
            {
                return result;
            }
        }

        return RecipeResult<Recipe>.Conflict(RecipeService.ConcurrentUpdateMessage);
    }

    /// <summary>
    /// Deletes the picture kept for the recipe id if no recipe has it any more: the recipe is gone, or
    /// a sample was put back over it. A picture that a recipe has stays.
    /// </summary>
    public async Task RemoveStaleAsync(string userId, string recipeId, CancellationToken cancellationToken)
    {
        if (await photos.GetAsync(userId, recipeId, cancellationToken) is { } photo)
        {
            await DeleteIfStaleAsync(userId, new RecipePhotoEntry(recipeId, photo.Hash, photo.Version), cancellationToken);
        }
    }

    /// <summary>
    /// <see cref="RemoveStaleAsync"/> for every picture of the user. One at a time, so that a hundred
    /// deletes do not take the free tier's whole throughput at once. Not atomic: a failure part-way
    /// leaves the rest, and the same call again finishes.
    /// </summary>
    public async Task RemoveAllStaleAsync(string userId, CancellationToken cancellationToken)
    {
        foreach (var entry in await photos.ListAsync(userId, cancellationToken))
        {
            await DeleteIfStaleAsync(userId, entry, cancellationToken);
        }
    }

    /// <summary>
    /// The recipe is read after the picture was, and the delete is only for the picture that was read.
    /// Picture and recipe are saved together, so a save that comes in between gives the picture a new
    /// version, and it stays.
    /// </summary>
    private async Task DeleteIfStaleAsync(string userId, RecipePhotoEntry entry, CancellationToken cancellationToken)
    {
        var found = await recipes.GetForUpdateAsync(userId, entry.RecipeId, cancellationToken);
        if (found?.Recipe.Photo != entry.Hash)
        {
            await photos.DeleteAsync(userId, entry.RecipeId, entry.Version, cancellationToken);
        }
    }

    private Recipe With(Recipe recipe, string? photo) =>
        recipe with { Photo = photo, UpdatedAt = IsoTimestamp.Format(clock.GetUtcNow()) };

    /// <summary>Null when another request changed the recipe first: try again with the new one.</summary>
    private static RecipeResult<Recipe>? ResultOf(ReplaceOutcome outcome) => outcome.Status switch
    {
        ReplaceStatus.Replaced => RecipeResult<Recipe>.Ok(outcome.Recipe!, outcome.Version!),
        ReplaceStatus.NotFound => RecipeResult<Recipe>.NotFound(),
        _ => null,
    };
}
