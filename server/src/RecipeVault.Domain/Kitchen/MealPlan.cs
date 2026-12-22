namespace RecipeVault.Domain.Kitchen;

/// <summary>
/// A user's meal plan: the whole document, as stored and as the web app reads it
/// (src/types/kitchen.ts).
/// </summary>
public sealed record MealPlan(IReadOnlyList<MealPlanEntry> Entries)
{
    public static MealPlan Empty { get; } = new([]);
}

/// <summary>
/// One recipe planned for one day. <see cref="Title"/> is the recipe's when it was planned, so the
/// plan can still show it after the recipe is deleted; <see cref="RecipeId"/> is not looked up.
/// </summary>
public sealed record MealPlanEntry(string Id, string Date, string RecipeId, string Title, int Servings);

/// <summary>An entry as sent: null for a field that is missing or of the wrong type.</summary>
public sealed record MealPlanEntryInput(string? Id, string? Date, string? RecipeId, string? Title, double? Servings);
