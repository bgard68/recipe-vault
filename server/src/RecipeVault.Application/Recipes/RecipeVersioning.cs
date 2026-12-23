using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// A recipe with the store's version of it (a Cosmos ETag, or a hash of the stored JSON). The
/// version changes whenever the stored recipe changes. Every store gives it as a strong HTTP
/// entity tag, quoted (<c>"..."</c>), so the API can send it as the <c>ETag</c> header unchanged
/// and compare an <c>If-Match</c> with it as an ordinal string.
/// </summary>
public sealed record VersionedRecipe(Recipe Recipe, string Version)
{
    /// <summary>
    /// How much the stored recipe takes beyond <see cref="Recipe"/>: the fields a newer version of the
    /// app added, which the store keeps through <see cref="IRecipeRepository.ReplaceAsync"/> and this
    /// version cannot show. They count towards the user's space (<see cref="RecipeStorageLimit"/>).
    /// Always set by <see cref="IRecipeRepository.GetForUpdateAsync"/>. A list may leave it at 0 when
    /// the store has its own <see cref="IRecipeRepository.HoldsMoreThanAsync"/>, as Cosmos DB's does.
    /// </summary>
    public long UnknownBytes { get; init; }
}

/// <summary>Helpers for a list of <see cref="VersionedRecipe"/>.</summary>
public static class VersionedRecipes
{
    public static IReadOnlyList<Recipe> Recipes(this IEnumerable<VersionedRecipe> recipes) =>
        recipes.Select(v => v.Recipe).ToList();

    /// <summary>
    /// Each recipe's version by recipe id. Ids are unique per user in every store; should one
    /// repeat anyway (a hand-edited local file), the last one listed wins rather than failing.
    /// </summary>
    public static IReadOnlyDictionary<string, string> VersionsById(this IEnumerable<VersionedRecipe> recipes)
    {
        var versions = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var recipe in recipes)
        {
            versions[recipe.Recipe.Id] = recipe.Version;
        }

        return versions;
    }
}

public enum ReplaceStatus
{
    Replaced,

    /// <summary>The stored recipe is no longer the version that was read: someone else changed it.</summary>
    Conflict,

    /// <summary>The recipe is gone: deleted since it was read.</summary>
    NotFound,
}

/// <summary>
/// The outcome of an optimistic-concurrency replace (<see cref="IRecipeRepository.ReplaceAsync"/>).
/// <see cref="Version"/> is the new version when <see cref="Status"/> is <see cref="ReplaceStatus.Replaced"/>.
/// </summary>
public sealed record ReplaceOutcome(ReplaceStatus Status, Recipe? Recipe, string? Version = null)
{
    public static ReplaceOutcome Conflict { get; } = new(ReplaceStatus.Conflict, null);

    public static ReplaceOutcome NotFound { get; } = new(ReplaceStatus.NotFound, null);

    public static ReplaceOutcome Replaced(Recipe recipe, string version) => new(ReplaceStatus.Replaced, recipe, version);
}

/// <summary>The outcome of a conditional delete (<see cref="IRecipeRepository.DeleteIfMatchAsync"/>).</summary>
public enum DeleteStatus
{
    Deleted,

    /// <summary>The stored recipe is not at the expected version; nothing was deleted.</summary>
    Conflict,

    /// <summary>The user has no recipe with that id.</summary>
    NotFound,
}
