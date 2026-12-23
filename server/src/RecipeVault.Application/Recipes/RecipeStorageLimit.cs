using System.Text.Json;
using System.Text.Json.Serialization;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// The per-user limit on the total size of the recipes, beside the one on their number
/// (<see cref="RecipeLimit"/>). Without it, 1,000 recipes of the largest size a request can save
/// would be over 1 GB of the free database's 25 GB.
/// <para>
/// The total is only added up when a save holds a recipe larger than
/// <see cref="UncheckedRecipeBytes"/>, a thousandth of the limit. Recipes no larger than that cannot
/// pass the limit by themselves, because there are at most 1,000 of them, so an ordinary save costs
/// nothing extra. Adding up reads the user's recipes, as one full list does; an update tried again
/// because the recipe changed meanwhile adds up again (<see cref="RecipeService.MaxUpdateAttempts"/>
/// times at most). The sizes come from the recipes themselves and are not stored, so recipes saved
/// before this limit count like any other.
/// </para>
/// <para>
/// A soft limit, like the one on the number. Small recipes saved after large ones have used up the
/// space are not refused, so an account can reach about twice the limit that way.
/// Requests that run at the same moment can also each pass the check, and together go over by what
/// they save; the next large save then sees it.
/// </para>
/// </summary>
public static class RecipeStorageLimit
{
    /// <summary>
    /// Most bytes of recipes one user can keep, counted as the JSON sent to the store: 20 MB. The
    /// samples are about 1.5 KB each, so 1,000 like them are 1.5 MB. That JSON writes a letter
    /// outside ASCII as six characters (\u0436), so text in Cyrillic or Japanese counts for two to
    /// three times its UTF-8 size. What Cosmos DB itself keeps for it has not been measured.
    /// </summary>
    public const int MaxBytesPerUser = 20_000_000;

    /// <summary>
    /// A recipe up to this size is saved without adding up the total: 20 KB, about 3,000 words of
    /// English or 3,000 letters outside ASCII.
    /// </summary>
    public const int UncheckedRecipeBytes = MaxBytesPerUser / RecipeService.MaxRecipesPerUser;

    public const string LimitReachedMessage =
        "You can keep up to 20 MB of recipes. Delete some or shorten the longest ones, then try again.";

    /// <summary>As the stores write a recipe (Infrastructure's RecipeJson); a test keeps the two equal.</summary>
    private static readonly JsonSerializerOptions StoredForm = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>The recipe's size in bytes, as the JSON sent to the store.</summary>
    public static long SizeOf(Recipe recipe) => JsonSerializer.SerializeToUtf8Bytes(recipe, StoredForm).Length;

    /// <summary>
    /// True when saving <paramref name="saving"/> would take the user's recipes past the limit. A
    /// recipe the user already has under the same id counts once, at its new size.
    /// </summary>
    public static async Task<bool> WouldExceedAsync(
        IRecipeRepository repository,
        string userId,
        IReadOnlyList<Recipe> saving,
        CancellationToken cancellationToken)
    {
        var sizes = saving.Select(SizeOf).ToList();
        if (sizes.All(size => size <= UncheckedRecipeBytes))
        {
            return false;
        }

        var room = MaxBytesPerUser - sizes.Sum();
        return room < 0
            || await repository.HoldsMoreThanAsync(userId, room, saving.Select(r => r.Id).ToHashSet(StringComparer.Ordinal), cancellationToken);
    }

    /// <summary>
    /// True when an update makes the recipe larger and that would take the user past the limit. One
    /// that leaves it as large or makes it smaller is always allowed, also over the limit.
    /// </summary>
    public static async Task<bool> WouldGrowPastAsync(
        IRecipeRepository repository,
        Recipe current,
        Recipe updated,
        CancellationToken cancellationToken)
    {
        // Compared with the same choices and numbers: "Breakfast" is longer than "Side" and "false"
        // than "true", but that is a few bytes at most and must not be refused as growth.
        var before = SizeOf(current with
        {
            Category = updated.Category,
            Difficulty = updated.Difficulty,
            PrepTime = updated.PrepTime,
            CookTime = updated.CookTime,
            Servings = updated.Servings,
            Rating = updated.Rating,
            Favorite = updated.Favorite,
            UpdatedAt = updated.UpdatedAt,
        });
        return SizeOf(updated) > before
            && await WouldExceedAsync(repository, updated.UserId, [updated], cancellationToken);
    }
}
