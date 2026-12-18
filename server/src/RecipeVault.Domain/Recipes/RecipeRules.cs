namespace RecipeVault.Domain.Recipes;

/// <summary>The fixed vocabularies and limits a recipe must respect.</summary>
public static class RecipeRules
{
    public static readonly IReadOnlySet<string> Categories = new HashSet<string>(StringComparer.Ordinal)
    {
        "Breakfast", "Lunch", "Dinner", "Dessert", "Snack", "Drink", "Baking", "Side",
    };

    public static readonly IReadOnlySet<string> Difficulties = new HashSet<string>(StringComparer.Ordinal)
    {
        "Easy", "Medium", "Hard",
    };

    public const string DefaultCategory = "Dinner";
    public const string DefaultDifficulty = "Medium";

    public const int MaxTags = 12;

    /// <summary>Longest accepted imageUrl/sourceUrl, in UTF-16 code units (as JavaScript counts).</summary>
    public const int MaxUrlLength = 2048;

    public const string TitleRequiredMessage = "Recipe title is required.";

    public static readonly NumberRange PrepTime = new(Default: 10, Min: 0, Max: 1440);
    public static readonly NumberRange CookTime = new(Default: 20, Min: 0, Max: 2880);
    public static readonly NumberRange Servings = new(Default: 4, Min: 1, Max: 100);
    public static readonly NumberRange Rating = new(Default: 0, Min: 0, Max: 5);
}

/// <summary>
/// A whole-number field's default and bounds. <see cref="Normalize"/> mirrors the original
/// API: a missing or non-finite value falls back (to the existing value on update), anything
/// else is rounded half-up like JavaScript's <c>Math.round</c> and clamped.
/// </summary>
public sealed record NumberRange(int Default, int Min, int Max)
{
    public int Normalize(double? value, int? existing)
    {
        if (value is not { } number || !double.IsFinite(number))
        {
            return existing ?? Default;
        }

        var rounded = Math.Floor(number + 0.5);
        return (int)Math.Clamp(rounded, Min, Max);
    }
}
