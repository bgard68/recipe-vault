using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// The per-user recipe cap (<see cref="RecipeService.MaxRecipesPerUser"/>), checked before a
/// create, an import or a samples restore writes. Shared by the plain and the keyed
/// (Idempotency-Key) paths so they cannot drift apart.
/// <para>
/// A soft cap: the count and the write are two steps, not one transaction, so requests from the
/// same user that run at the same moment can each pass the check and together go a little past
/// the cap (by at most what those requests add). That is accepted: the cap exists to bound one
/// account's storage and list size, not as an exact quota, and an exact one would need every
/// write in the partition serialized through a counter document.
/// </para>
/// </summary>
public static class RecipeLimit
{
    public const string LimitReachedMessage =
        "You can keep up to 1,000 recipes. Delete some before adding more.";

    /// <summary>
    /// Why saving <paramref name="saving"/>, of which <paramref name="adding"/> are new to the user,
    /// is refused: past this cap, or past the one on their total size
    /// (<see cref="RecipeStorageLimit"/>). Null when it is not.
    /// </summary>
    public static async Task<string?> RefusalAsync(
        IRecipeRepository repository,
        string userId,
        IReadOnlyList<Recipe> saving,
        int adding,
        CancellationToken cancellationToken)
    {
        if (await WouldExceedAsync(repository, userId, adding, cancellationToken))
        {
            return LimitReachedMessage;
        }

        return await RecipeStorageLimit.WouldExceedAsync(repository, userId, saving, cancellationToken)
            ? RecipeStorageLimit.LimitReachedMessage
            : null;
    }

    /// <summary>True when adding <paramref name="adding"/> new recipes would take the user past the cap.</summary>
    private static async Task<bool> WouldExceedAsync(
        IRecipeRepository repository,
        string userId,
        int adding,
        CancellationToken cancellationToken)
    {
        if (adding <= 0)
        {
            return false;
        }

        var count = await repository.CountByUserAsync(userId, cancellationToken);
        return count + adding > RecipeService.MaxRecipesPerUser;
    }
}
