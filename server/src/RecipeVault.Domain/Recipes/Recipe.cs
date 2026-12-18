namespace RecipeVault.Domain.Recipes;

/// <summary>
/// A saved recipe, owned by one user. The shape (and property order) is the JSON contract the
/// React frontend and the stored documents use. Timestamps are ISO-8601 UTC strings with
/// milliseconds (see <see cref="IsoTimestamp"/>), kept as strings so existing documents round-trip
/// byte-for-byte and sort correctly as text.
/// </summary>
public sealed record Recipe(
    string Id,
    string UserId,
    string Title,
    string Description,
    string Category,
    string Difficulty,
    int PrepTime,
    int CookTime,
    int Servings,
    int Rating,
    bool Favorite,
    IReadOnlyList<string> Tags,
    IReadOnlyList<Ingredient> Ingredients,
    IReadOnlyList<string> Steps,
    string Notes,
    string? ImageUrl,
    string? SourceUrl,
    string CreatedAt,
    string UpdatedAt);

/// <summary>One ingredient line. <see cref="Item"/> is required; the rest may be empty.</summary>
public sealed record Ingredient(string Id, string Amount, string Unit, string Item);
