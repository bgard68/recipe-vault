using RecipeVault.Application.Publishing;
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

/// <summary>Sample copies as they are saved: the one place both list services stamp them.</summary>
public static class SampleRecipeStamping
{
    /// <summary>The user's copies of the samples, dated now so they read as new in the list.</summary>
    public static List<Recipe> StampedFor(this ISampleRecipeSource samples, string userId, TimeProvider clock)
    {
        var now = IsoTimestamp.Format(clock.GetUtcNow());
        return samples.ForUser(userId).Select(r => r with { CreatedAt = now, UpdatedAt = now }).ToList();
    }

    /// <summary>
    /// <see cref="StampedFor"/> and the public recipes that accounts are given
    /// (<paramref name="publicSamples"/>; null where there is no publishing). One that stands for a sample
    /// has its id and takes its place.
    /// </summary>
    public static async Task<IReadOnlyList<Recipe>> StampedWithPublicAsync(
        this ISampleRecipeSource samples, PublicSamples? publicSamples, string userId, TimeProvider clock, CancellationToken cancellationToken)
    {
        var recipes = samples.StampedFor(userId, clock);
        if (publicSamples is not null)
        {
            var now = IsoTimestamp.Format(clock.GetUtcNow());
            foreach (var given in await publicSamples.ForUserAsync(userId, recipes.Select(r => r.Id).ToList(), cancellationToken))
            {
                var recipe = given with { CreatedAt = now, UpdatedAt = now };
                var place = recipes.FindIndex(r => r.Id == recipe.Id);
                if (place < 0)
                {
                    recipes.Add(recipe);
                }
                else
                {
                    recipes[place] = recipe;
                }
            }
        }

        return recipes;
    }
}

/// <summary>How <see cref="RecipeService.RestoreSamplesAsync"/> brings the samples back.</summary>
public enum SampleRestoreMode
{
    /// <summary>Re-add only the samples the user no longer has; edited samples are kept as they are.</summary>
    Missing,

    /// <summary>Put every sample back to its original, overwriting the user's edits to the samples.</summary>
    Reset,
}
