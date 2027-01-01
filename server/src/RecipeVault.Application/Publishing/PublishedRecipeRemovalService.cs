using RecipeVault.Application.Account;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Publishing;

/// <summary>
/// Every way a recipe or its picture can go, with the public copy: the endpoints call this and none of
/// the services below it, which know nothing of publishing. A refused delete leaves what is public.
/// The public copy goes last, and the clean-up also runs when the recipe is already gone, so a failure
/// in between is finished by the same request again.
/// </summary>
public sealed class PublishedRecipeRemovalService(
    RecipeRemovalService recipes, RecipePhotoService photos, PublicationRemovalService publications)
{
    /// <inheritdoc cref="RecipeRemovalService.DeleteAsync"/>
    public async Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken)
    {
        var deleted = await recipes.DeleteAsync(userId, id, cancellationToken);
        await UnpublishAsync(userId, id, deleted);
        return deleted;
    }

    /// <inheritdoc cref="RecipeRemovalService.DeleteIfMatchAsync"/>
    public async Task<RecipeResult<bool>> DeleteIfMatchAsync(
        string userId, string id, string expectedVersion, CancellationToken cancellationToken)
    {
        var result = await recipes.DeleteIfMatchAsync(userId, id, expectedVersion, cancellationToken);
        if (result.Status is RecipeResultStatus.Ok or RecipeResultStatus.NotFound)
        {
            await UnpublishAsync(userId, id, result.Status == RecipeResultStatus.Ok);
        }

        return result;
    }

    /// <summary>
    /// As <see cref="RecipeRemovalService.RestoreSamplesAsync"/>. A reset is an edit, so the recipe stays
    /// public as it was; only the public copy of a picture that the reset removed goes.
    /// </summary>
    public async Task<RecipeResult<IReadOnlyList<Recipe>>> RestoreSamplesAsync(
        string userId, SampleRestoreMode mode, CancellationToken cancellationToken)
    {
        var result = await recipes.RestoreSamplesAsync(userId, mode, cancellationToken);
        if (mode == SampleRestoreMode.Reset && result.Status == RecipeResultStatus.Ok)
        {
            // Not cancelled with the request: the samples are already overwritten.
            await publications.RemoveStalePhotosAsync(userId, CancellationToken.None);
        }

        return result;
    }

    /// <summary>
    /// As <see cref="RecipeRemovalService.DeleteUserDataAsync"/>. The public copies go first, so none
    /// outlives the recipes, and once more afterwards, for one published while this ran.
    /// </summary>
    public async Task<DeletedUserData> DeleteUserDataAsync(string userId, UserDataParts parts, CancellationToken cancellationToken)
    {
        if (!parts.HasFlag(UserDataParts.Recipes))
        {
            return await recipes.DeleteUserDataAsync(userId, parts, cancellationToken);
        }

        await publications.RemoveAllAsync(userId, cancellationToken);
        var deleted = await recipes.DeleteUserDataAsync(userId, parts, cancellationToken);
        await publications.RemoveAllAsync(userId, cancellationToken);
        return deleted;
    }

    /// <summary>As <see cref="RecipePhotoService.RemoveAsync"/>. Whoever removes their picture does not want it public either.</summary>
    public async Task<RecipeResult<Recipe>> RemovePhotoAsync(string userId, string id, CancellationToken cancellationToken)
    {
        var result = await photos.RemoveAsync(userId, id, cancellationToken);
        if (result.Status == RecipeResultStatus.Ok)
        {
            await publications.RemovePhotoAsync(userId, id, CancellationToken.None);
        }

        return result;
    }

    private Task UnpublishAsync(string userId, string id, bool deleted) =>
        CleanUpAfterDelete.RunAsync(deleted, () => publications.RemoveAsync(userId, id, CancellationToken.None));
}
