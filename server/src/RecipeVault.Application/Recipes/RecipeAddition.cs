using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// A create or an import as both paths run it, the plain one (<see cref="RecipeService"/>) and
/// the keyed one (<see cref="Idempotency.IdempotentRecipeService"/>): which recipes it would save
/// (<see cref="RecipeDrafts"/>) and how the saved recipes are answered. Each path keeps only what
/// is its own -- where the ids come from and how it writes -- and runs a create and an import
/// through one flow, so the two operations cannot drift apart within a path, and the two paths
/// cannot answer the same save differently.
/// </summary>
/// <typeparam name="T">What the operation answers with: one recipe, or the list of them.</typeparam>
internal sealed class RecipeAddition<T>(
    Func<string, Func<string>, DateTimeOffset, RecipeResult<IReadOnlyList<Recipe>>> draft,
    Func<IReadOnlyList<VersionedRecipe>, RecipeResult<T>> answer)
{
    /// <summary>
    /// The recipes to save in <paramref name="recipes"/> and null; or, when the input is refused,
    /// the refusal to answer with (<see cref="RecipeResultStatus.Invalid"/>) and no recipes.
    /// Writes nothing.
    /// </summary>
    public RecipeResult<T>? Draft(string userId, Func<string> newId, DateTimeOffset now, out IReadOnlyList<Recipe> recipes)
    {
        var drafts = draft(userId, newId, now);
        switch (drafts.Status)
        {
            case RecipeResultStatus.Ok:
                recipes = drafts.Value!;
                return null;
            case RecipeResultStatus.Invalid:
                recipes = [];
                return RecipeResult<T>.Invalid(drafts.Error!);
            default:
                // RecipeDrafts refuses only with Invalid; anything else is a bug to surface, not to answer.
                throw new InvalidOperationException($"Drafting a recipe save gave the unexpected status {drafts.Status}.");
        }
    }

    /// <summary>The answer for the recipes as saved, each with its version.</summary>
    public RecipeResult<T> Answer(IReadOnlyList<VersionedRecipe> saved) => answer(saved);
}

/// <summary>The two additions: a create and an import.</summary>
internal static class RecipeAddition
{
    /// <summary>One recipe (<see cref="RecipeDrafts.ForCreate"/>), answered with it and its version.</summary>
    public static RecipeAddition<Recipe> Create(RecipeInput input) => new(
        (userId, newId, now) => AsList(RecipeDrafts.ForCreate(input, userId, newId, now)),
        saved => RecipeResult<Recipe>.Ok(saved[0].Recipe, saved[0].Version));

    /// <summary>
    /// Up to <see cref="RecipeService.MaxImportCount"/> recipes (<see cref="RecipeDrafts.ForImport"/>),
    /// answered with the list and each one's version by id.
    /// </summary>
    public static RecipeAddition<IReadOnlyList<Recipe>> Import(IReadOnlyList<RecipeInput?> inputs) => new(
        (userId, newId, now) => RecipeDrafts.ForImport(inputs, userId, newId, now),
        saved => RecipeResult<IReadOnlyList<Recipe>>.Ok(saved.Recipes(), saved.VersionsById()));

    private static RecipeResult<IReadOnlyList<Recipe>> AsList(RecipeResult<Recipe> draft) =>
        draft.Status == RecipeResultStatus.Ok
            ? RecipeResult<IReadOnlyList<Recipe>>.Ok([draft.Value!])
            : RecipeResult<IReadOnlyList<Recipe>>.Invalid(draft.Error!);
}
