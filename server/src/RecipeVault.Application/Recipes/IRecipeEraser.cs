namespace RecipeVault.Application.Recipes;

/// <summary>
/// Deletes every recipe of one user, for "delete all my data". Kept apart from
/// <see cref="IRecipeRepository"/> because only that one use case needs it.
/// </summary>
public interface IRecipeEraser
{
    /// <summary>
    /// Deletes every recipe <paramref name="userId"/> has and returns how many this call deleted.
    /// The store's own records (the "samples added" marker, Idempotency-Key records) are not
    /// recipes and are left alone. Not atomic: a failure part-way leaves the rest, and a repeat
    /// deletes what is left (0 when nothing is).
    /// </summary>
    Task<int> DeleteAllRecipesAsync(string userId, CancellationToken cancellationToken);
}
