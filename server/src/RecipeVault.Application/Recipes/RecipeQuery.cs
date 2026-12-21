using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// Filters for the recipe list. <paramref name="Search"/> matches title, description, tags and
/// ingredient items case-insensitively; a <paramref name="Category"/> of "All" means no filter.
/// </summary>
public sealed record RecipeQuery(string? Search = null, string? Category = null, bool FavoritesOnly = false)
{
    public static RecipeQuery None { get; } = new();

    /// <summary>The recipes that match, in the order given, each keeping its version.</summary>
    public IReadOnlyList<VersionedRecipe> Apply(IEnumerable<VersionedRecipe> recipes)
    {
        var category = Category?.Trim();
        var search = Search?.Trim().ToLowerInvariant();

        if (!string.IsNullOrEmpty(category) && category != "All")
        {
            recipes = recipes.Where(r => r.Recipe.Category == category);
        }

        if (FavoritesOnly)
        {
            recipes = recipes.Where(r => r.Recipe.Favorite);
        }

        if (!string.IsNullOrEmpty(search))
        {
            recipes = recipes.Where(r => Matches(r.Recipe, search));
        }

        return recipes.ToList();
    }

    private static bool Matches(Recipe recipe, string search) =>
        Contains(recipe.Title, search) ||
        Contains(recipe.Description, search) ||
        recipe.Tags.Any(t => Contains(t, search)) ||
        recipe.Ingredients.Any(i => Contains(i.Item, search));

    private static bool Contains(string text, string lowerSearch) =>
        text.ToLowerInvariant().Contains(lowerSearch, StringComparison.Ordinal);
}
