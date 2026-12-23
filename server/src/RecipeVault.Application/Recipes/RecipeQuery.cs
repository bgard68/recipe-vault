namespace RecipeVault.Application.Recipes;

/// <summary>
/// Filters for the recipe list. <paramref name="Search"/> is read by <see cref="RecipeSearch"/>:
/// <c>#tag</c> filters, as in the web app's search box, and the rest as one phrase (the app looks for
/// each word) matched in the title, description, tags and ingredient items case-insensitively. A
/// <paramref name="Category"/> of "All" means no filter.
/// </summary>
public sealed record RecipeQuery(string? Search = null, string? Category = null, bool FavoritesOnly = false)
{
    public static RecipeQuery None { get; } = new();

    /// <summary>The recipes that match, in the order given, each keeping its version.</summary>
    public IReadOnlyList<VersionedRecipe> Apply(IEnumerable<VersionedRecipe> recipes)
    {
        var category = Category?.Trim();
        var search = RecipeSearch.Parse(Search);

        if (!string.IsNullOrEmpty(category) && category != "All")
        {
            recipes = recipes.Where(r => r.Recipe.Category == category);
        }

        if (FavoritesOnly)
        {
            recipes = recipes.Where(r => r.Recipe.Favorite);
        }

        if (!search.IsEmpty)
        {
            recipes = recipes.Where(r => search.Matches(r.Recipe));
        }

        return recipes.ToList();
    }
}
