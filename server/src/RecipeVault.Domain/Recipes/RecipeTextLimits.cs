namespace RecipeVault.Domain.Recipes;

/// <summary>
/// The length and count limits of <see cref="RecipeRules"/>, checked on a built recipe. Only the
/// fields the caller sent are checked: an update that leaves a field out keeps its stored value as
/// it is, even one saved before these limits existed, so it cannot fail on text it did not send.
/// Values are checked as stored (trimmed; blank steps and ingredients dropped; tags cleaned).
/// </summary>
public static class RecipeTextLimits
{
    /// <summary>The first limit <paramref name="recipe"/> breaks in a field <paramref name="input"/> sent, or null.</summary>
    public static string? FirstViolation(RecipeInput input, Recipe recipe)
    {
        if (input.Title is not null && recipe.Title.Length > RecipeRules.MaxTitleLength)
        {
            return TooLong("title", RecipeRules.MaxTitleLength);
        }

        if (input.Description is not null && recipe.Description.Length > RecipeRules.MaxDescriptionLength)
        {
            return TooLong("description", RecipeRules.MaxDescriptionLength);
        }

        if (input.Notes is not null && recipe.Notes.Length > RecipeRules.MaxNotesLength)
        {
            return TooLong("notes", RecipeRules.MaxNotesLength);
        }

        if (input.Tags is not null && recipe.Tags.Any(t => t.Length > RecipeRules.MaxTagLength))
        {
            return TooLong("Each tag", RecipeRules.MaxTagLength);
        }

        if (input.Steps is not null && StepsViolation(recipe.Steps) is { } steps)
        {
            return steps;
        }

        return IngredientsViolation(input, recipe);
    }

    private static string? StepsViolation(IReadOnlyList<string> steps)
    {
        if (steps.Count > RecipeRules.MaxSteps)
        {
            return $"A recipe can have at most {RecipeRules.MaxSteps} steps.";
        }

        return steps.Any(s => s.Length > RecipeRules.MaxStepLength) ? TooLong("Each step", RecipeRules.MaxStepLength) : null;
    }

    private static string? IngredientsViolation(RecipeInput input, Recipe recipe)
    {
        if (input.Ingredients is null)
        {
            return null;
        }

        if (recipe.Ingredients.Count > RecipeRules.MaxIngredients)
        {
            return $"A recipe can have at most {RecipeRules.MaxIngredients} ingredients.";
        }

        foreach (var (ingredient, index) in recipe.Ingredients.Select((ingredient, index) => (ingredient, index)))
        {
            var field = ingredient.Id.Length > RecipeRules.MaxIngredientFieldLength ? "id"
                : ingredient.Amount.Length > RecipeRules.MaxIngredientFieldLength ? "amount"
                : ingredient.Unit.Length > RecipeRules.MaxIngredientFieldLength ? "unit"
                : ingredient.Item.Length > RecipeRules.MaxIngredientFieldLength ? "item"
                : null;
            if (field is not null)
            {
                return TooLong($"Ingredient {index + 1} {field}", RecipeRules.MaxIngredientFieldLength);
            }
        }

        return null;
    }

    private static string TooLong(string field, int max) => $"{field} must be at most {max} characters.";
}
