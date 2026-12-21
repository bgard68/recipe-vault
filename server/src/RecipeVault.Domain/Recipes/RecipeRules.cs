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

    // Text limits, in UTF-16 code units (as JavaScript counts), checked after trimming. With the
    // per-user recipe cap they bound what one account can store and how large its list can get.
    // Every sample recipe (Samples/sample-recipes.json, src/data/seedRecipes.ts) is well inside them.
    public const int MaxTitleLength = 200;
    public const int MaxDescriptionLength = 2000;

    /// <summary>
    /// Longest notes. Larger than the other text fields because an import may carry one recipe
    /// larger than the 64 KiB single-recipe body (pinned by BodyLimitTests, whose import has
    /// 100 KiB of notes).
    /// </summary>
    public const int MaxNotesLength = 100 * 1024;

    public const int MaxTagLength = 50;
    public const int MaxStepLength = 2000;
    public const int MaxSteps = 100;
    public const int MaxIngredients = 200;

    /// <summary>Longest ingredient amount, unit, item or id.</summary>
    public const int MaxIngredientFieldLength = 300;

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
