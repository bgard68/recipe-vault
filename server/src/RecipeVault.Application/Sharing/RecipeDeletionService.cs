using RecipeVault.Application.Recipes;

namespace RecipeVault.Application.Sharing;

/// <summary>
/// Deletes a recipe and then the records of its sharing. The link stops with the recipe itself, and
/// a sample restored later under the same id does not bring it back (<see cref="RecipeShare.RecipeCreatedAt"/>),
/// so a failure in between only leaves records behind. The same request again removes them: the
/// clean-up also runs when the recipe is already gone. A refused delete (the recipe changed) leaves
/// the sharing as it was.
/// </summary>
public sealed class RecipeDeletionService(RecipeService recipes, RecipeSharingService sharing)
{
    public async Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken)
    {
        var deleted = await recipes.DeleteAsync(userId, id, cancellationToken);
        await EndSharingAsync(userId, id);
        return deleted;
    }

    /// <inheritdoc cref="RecipeService.DeleteIfMatchAsync"/>
    public async Task<RecipeResult<bool>> DeleteIfMatchAsync(
        string userId,
        string id,
        string expectedVersion,
        CancellationToken cancellationToken)
    {
        var result = await recipes.DeleteIfMatchAsync(userId, id, expectedVersion, cancellationToken);
        if (result.Status is RecipeResultStatus.Ok or RecipeResultStatus.NotFound)
        {
            await EndSharingAsync(userId, id);
        }

        return result;
    }

    /// <summary>
    /// Not cancelled with the request: the recipe is already gone, so a caller who hangs up now
    /// would only leave its records behind.
    /// </summary>
    private Task EndSharingAsync(string userId, string id) => sharing.TurnOffAsync(userId, id, CancellationToken.None);
}
