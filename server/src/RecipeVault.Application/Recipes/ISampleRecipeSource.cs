using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// The original sample recipes every account starts with. The originals are read-only: each call
/// returns fresh copies, so a user's edits (saved under their own id) can never change what the
/// next account, or a later restore, receives.
/// </summary>
public interface ISampleRecipeSource
{
    /// <summary>Copies of the original samples, owned by <paramref name="userId"/>. Ids are stable ("seed-...").</summary>
    IReadOnlyList<Recipe> ForUser(string userId);
}

/// <summary>How <see cref="RecipeService.RestoreSamplesAsync"/> brings the samples back.</summary>
public enum SampleRestoreMode
{
    /// <summary>Re-add only the samples the user no longer has; edited samples are kept as they are.</summary>
    Missing,

    /// <summary>Put every sample back to its original, overwriting the user's edits to the samples.</summary>
    Reset,
}
