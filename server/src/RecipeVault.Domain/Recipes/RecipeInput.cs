namespace RecipeVault.Domain.Recipes;

/// <summary>
/// What a caller sent to create or change a recipe. Every field is optional: <c>null</c> means
/// "not sent", which keeps the existing value on update or takes the default on create.
/// Numbers are raw doubles (null when the sent value was not a number at all); clamping and
/// rounding are <see cref="RecipeBuilder"/>'s job. For the two link fields an empty string is
/// different from null: it clears the link.
/// </summary>
public sealed record RecipeInput(
    string? Title = null,
    string? Description = null,
    string? Category = null,
    string? Difficulty = null,
    double? PrepTime = null,
    double? CookTime = null,
    double? Servings = null,
    double? Rating = null,
    bool? Favorite = null,
    IReadOnlyList<string>? Tags = null,
    IReadOnlyList<IngredientInput>? Ingredients = null,
    IReadOnlyList<string>? Steps = null,
    string? Notes = null,
    string? ImageUrl = null,
    string? SourceUrl = null)
{
    public static RecipeInput Empty { get; } = new();
}

/// <summary>An ingredient line as sent; entries without an <see cref="Item"/> are dropped.</summary>
public sealed record IngredientInput(string? Id, string? Amount, string? Unit, string? Item);
