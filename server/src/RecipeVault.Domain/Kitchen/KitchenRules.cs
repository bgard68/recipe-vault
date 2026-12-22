using RecipeVault.Domain.Recipes;

namespace RecipeVault.Domain.Kitchen;

/// <summary>
/// The limits of the meal plan and the shopping list. Text limits are in UTF-16 code units (as
/// JavaScript counts), checked after trimming. The web app's copy is KITCHEN_LIMITS in
/// src/types/kitchen.ts.
/// </summary>
public static class KitchenRules
{
    public const int MaxPlanEntries = 200;
    public const int MaxShoppingItems = 300;

    /// <summary>Longest title of a planned recipe, or of a recipe an item is for: a recipe's own limit.</summary>
    public const int MaxTitleLength = RecipeRules.MaxTitleLength;

    /// <summary>Longest amount, unit or item: a recipe ingredient's own limit, so every ingredient fits on the list.</summary>
    public const int MaxItemFieldLength = RecipeRules.MaxIngredientFieldLength;

    public const int MaxSources = 10;
    public const int MaxIdLength = 100;

    /// <summary>How a planned day is written: a calendar day, with no time and no time zone.</summary>
    public const string DateFormat = "yyyy-MM-dd";
}
