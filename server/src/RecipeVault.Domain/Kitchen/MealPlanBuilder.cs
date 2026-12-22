using System.Globalization;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Domain.Kitchen;

/// <summary>
/// Turns the entries a caller sent into a valid <see cref="MealPlan"/>, or says what is wrong with
/// the first bad one. Strict, unlike <c>RecipeBuilder</c>: the document replaces the stored one
/// whole, so quietly dropping or changing an entry would lose part of the user's plan.
/// </summary>
public static class MealPlanBuilder
{
    public static readonly string TooManyMessage = $"A meal plan can have at most {KitchenRules.MaxPlanEntries} entries.";

    public static KitchenBuildResult<MealPlan> Build(IReadOnlyList<MealPlanEntryInput> inputs)
    {
        ArgumentNullException.ThrowIfNull(inputs);
        if (inputs.Count > KitchenRules.MaxPlanEntries)
        {
            return KitchenBuildResult<MealPlan>.Invalid(TooManyMessage);
        }

        var ids = new HashSet<string>(StringComparer.Ordinal);
        var entries = new List<MealPlanEntry>(inputs.Count);
        foreach (var input in inputs)
        {
            if (Problem(input, $"Entry {entries.Count + 1}", ids) is { } problem)
            {
                return KitchenBuildResult<MealPlan>.Invalid(problem);
            }

            // Problem found every field present and valid.
            entries.Add(new MealPlanEntry(input.Id!, input.Date!, input.RecipeId!, input.Title!.Trim(), (int)input.Servings!.Value));
        }

        return KitchenBuildResult<MealPlan>.Valid(new MealPlan(entries));
    }

    private static string? Problem(MealPlanEntryInput input, string name, HashSet<string> ids) =>
        KitchenChecks.UniqueId(input.Id, $"{name} id", ids)
        ?? DateProblem(input.Date, name)
        ?? KitchenChecks.Id(input.RecipeId, $"{name} recipeId")
        ?? KitchenChecks.Text(input.Title, $"{name} title", KitchenRules.MaxTitleLength)
        ?? ServingsProblem(input.Servings, name);

    private static string? DateProblem(string? date, string name) =>
        date?.Length == KitchenRules.DateFormat.Length
        && DateOnly.TryParseExact(date, KitchenRules.DateFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out _)
            ? null
            : $"{name} date must be a real day written as YYYY-MM-DD.";

    /// <summary>A recipe's own range, refused rather than clamped.</summary>
    private static string? ServingsProblem(double? servings, string name)
    {
        var range = RecipeRules.Servings;
        return servings is { } number && double.IsInteger(number) && number >= range.Min && number <= range.Max
            ? null
            : $"{name} servings must be a whole number from {range.Min} to {range.Max}.";
    }
}
