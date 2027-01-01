using RecipeVault.Application.Account;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Photos;

/// <summary>
/// Every way a recipe can go, with its picture: deleting it, resetting the samples and deleting "my
/// data". The services below it know nothing of pictures, and this one nothing of public copies: the
/// endpoints call <see cref="Publishing.PublishedRecipeRemovalService"/>, which calls this.
/// <para>
/// The Cosmos DB store deletes one recipe and its picture in one step. What that does not cover (the
/// local store, a reset, "my data", a picture saved at the same moment) is cleaned up here, and last:
/// once its recipe is gone nobody can open a picture, so a failure in between only leaves it stored,
/// and the same request again removes it, because the clean-up also runs when the recipe is already
/// gone.
/// </para>
/// </summary>
public sealed class RecipeRemovalService(
    RecipeDeletionService deletion, SampleRestoreService samples, UserDataService userData, RecipePhotoService photos)
{
    /// <inheritdoc cref="RecipeDeletionService.DeleteAsync"/>
    public async Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken)
    {
        var deleted = await deletion.DeleteAsync(userId, id, cancellationToken);
        await RemovePhotoAsync(userId, id, deleted);
        return deleted;
    }

    /// <summary>As <see cref="RecipeDeletionService.DeleteIfMatchAsync"/>. A refused delete leaves the picture too.</summary>
    public async Task<RecipeResult<bool>> DeleteIfMatchAsync(
        string userId,
        string id,
        string expectedVersion,
        CancellationToken cancellationToken)
    {
        var result = await deletion.DeleteIfMatchAsync(userId, id, expectedVersion, cancellationToken);
        if (result.Status is RecipeResultStatus.Ok or RecipeResultStatus.NotFound)
        {
            await RemovePhotoAsync(userId, id, result.Status == RecipeResultStatus.Ok);
        }

        return result;
    }

    /// <summary>
    /// As <see cref="SampleRestoreService.RestoreAsync"/>. A reset also removes the pictures the user
    /// gave the samples; <see cref="SampleRestoreMode.Missing"/> overwrites nothing, so it removes none.
    /// </summary>
    public async Task<RecipeResult<IReadOnlyList<Recipe>>> RestoreSamplesAsync(
        string userId,
        SampleRestoreMode mode,
        CancellationToken cancellationToken)
    {
        var result = await samples.RestoreAsync(userId, mode, cancellationToken);
        if (mode == SampleRestoreMode.Reset && result.Status == RecipeResultStatus.Ok)
        {
            // Not cancelled with the request: the samples are already overwritten.
            await photos.RemoveAllStaleAsync(userId, CancellationToken.None);
        }

        return result;
    }

    /// <summary>As <see cref="UserDataService.DeleteAsync"/>. The pictures are part of the recipes.</summary>
    public async Task<DeletedUserData> DeleteUserDataAsync(string userId, UserDataParts parts, CancellationToken cancellationToken)
    {
        var deleted = await userData.DeleteAsync(userId, parts, cancellationToken);
        if (parts.HasFlag(UserDataParts.Recipes))
        {
            await photos.RemoveAllStaleAsync(userId, cancellationToken);
        }

        return deleted;
    }

    private Task RemovePhotoAsync(string userId, string id, bool deleted) =>
        CleanUpAfterDelete.RunAsync(deleted, () => photos.RemoveStaleAsync(userId, id, CancellationToken.None));
}
