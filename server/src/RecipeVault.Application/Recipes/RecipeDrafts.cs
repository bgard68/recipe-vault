using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// Turns create and import input into the recipes to save, with the rules both the plain and the
/// keyed (<see cref="Idempotency.IdempotentRecipeService"/>) paths apply. The caller supplies the
/// ids: random for a plain request, derived from the Idempotency-Key for a keyed one. Kept in one
/// place so the two paths cannot drift apart on what a valid create or import is.
/// </summary>
public static class RecipeDrafts
{
    /// <summary>The recipe a create would save, or why the input was refused. Writes nothing.</summary>
    public static RecipeResult<Recipe> ForCreate(RecipeInput input, string userId, Func<string> newId, DateTimeOffset now)
    {
        // Checked before anything else, so a create without a title says so even when other
        // fields are also wrong.
        if (string.IsNullOrWhiteSpace(input.Title))
        {
            return RecipeResult<Recipe>.Invalid(RecipeRules.TitleRequiredMessage);
        }

        var built = RecipeBuilder.Build(input, userId, existing: null, newId, now);
        return built.IsValid ? RecipeResult<Recipe>.Ok(built.Recipe) : RecipeResult<Recipe>.Invalid(built.Error);
    }

    /// <summary>
    /// The recipes an import would save: up to <see cref="RecipeService.MaxImportCount"/> entries,
    /// skipping entries that are not objects or have no title. The first invalid entry refuses the
    /// whole import, named 1-based so the user can fix the file. Writes nothing.
    /// </summary>
    public static RecipeResult<IReadOnlyList<Recipe>> ForImport(
        IReadOnlyList<RecipeInput?> inputs,
        string userId,
        Func<string> newId,
        DateTimeOffset now)
    {
        var toSave = new List<Recipe>();
        foreach (var (input, index) in inputs.Take(RecipeService.MaxImportCount).Select((input, index) => (input, index)))
        {
            if (input is null || string.IsNullOrWhiteSpace(input.Title))
            {
                continue;
            }

            var built = RecipeBuilder.Build(input, userId, existing: null, newId, now);
            if (!built.IsValid)
            {
                return RecipeResult<IReadOnlyList<Recipe>>.Invalid($"Recipe {index + 1}: {built.Error}");
            }

            toSave.Add(built.Recipe);
        }

        return RecipeResult<IReadOnlyList<Recipe>>.Ok(toSave);
    }
}
