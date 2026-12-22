using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Sharing;

/// <summary>
/// Restores the sample recipes and, after a reset, removes the sharing of the versions it overwrote.
/// Their links stopped with the reset itself (<see cref="RecipeShare.RecipeCreatedAt"/>), so a
/// failure in between only leaves records behind, and the same reset again removes them. A refused
/// restore changes no recipe and leaves the sharing as it was, and so does
/// <see cref="SampleRestoreMode.Missing"/>, which overwrites nothing.
/// </summary>
public sealed class SampleRestoreService(RecipeService recipes, RecipeSharingService sharing)
{
    /// <inheritdoc cref="RecipeService.RestoreSamplesAsync"/>
    public async Task<RecipeResult<IReadOnlyList<Recipe>>> RestoreAsync(
        string userId,
        SampleRestoreMode mode,
        CancellationToken cancellationToken)
    {
        var result = await recipes.RestoreSamplesAsync(userId, mode, cancellationToken);
        if (mode == SampleRestoreMode.Reset && result.Status == RecipeResultStatus.Ok)
        {
            // Not cancelled with the request: the samples are already overwritten, so a caller who
            // hangs up now would only leave the old records behind.
            await sharing.RemoveStaleAsync(userId, result.Value!.Select(r => r.Id).ToList(), CancellationToken.None);
        }

        return result;
    }
}
