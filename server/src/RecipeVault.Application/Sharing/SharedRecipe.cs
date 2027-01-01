using System.Globalization;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Sharing;

/// <summary>
/// What anyone with the link sees. Its own type, filled field by field, so a field added to
/// <see cref="Recipe"/> later is not shown until someone adds it here on purpose. Left out: the
/// owner, the ids, the rating, the favorite mark, the notes and the dates.
/// </summary>
public sealed record SharedRecipe(
    string Title,
    string Description,
    string Category,
    string Difficulty,
    int PrepTime,
    int CookTime,
    int Servings,
    IReadOnlyList<string> Tags,
    IReadOnlyList<SharedIngredient> Ingredients,
    IReadOnlyList<string> Steps,
    string? ImageUrl,
    string? SourceUrl)
{
    public static SharedRecipe From(Recipe recipe) => new(
        recipe.Title,
        recipe.Description,
        recipe.Category,
        recipe.Difficulty,
        recipe.PrepTime,
        recipe.CookTime,
        recipe.Servings,
        recipe.Tags,
        recipe.Ingredients
            .Select((ingredient, index) => new SharedIngredient(
                (index + 1).ToString(CultureInfo.InvariantCulture), ingredient.Amount, ingredient.Unit, ingredient.Item))
            .ToList(),
        recipe.Steps,
        WebLink(recipe.ImageUrl),
        WebLink(recipe.SourceUrl));

    /// <summary>Saving a recipe already refuses other schemes; checked again because strangers open these links.</summary>
    internal static string? WebLink(string? link) =>
        Uri.TryCreate(link, UriKind.Absolute, out var uri) && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp)
            ? link
            : null;
}

/// <summary>One ingredient line. <see cref="Id"/> is its place in the list, never the stored id.</summary>
public sealed record SharedIngredient(string Id, string Amount, string Unit, string Item);
