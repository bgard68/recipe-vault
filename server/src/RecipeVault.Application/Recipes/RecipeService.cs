using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// The recipe use cases. Every operation takes the signed-in user's id and touches only that
/// user's recipes.
/// </summary>
public sealed class RecipeService(IRecipeRepository repository, TimeProvider clock)
{
    /// <summary>Entries past this many in one import are ignored, as in the original API.</summary>
    public const int MaxImportCount = 100;

    private static readonly Func<string> NewId = static () => Guid.NewGuid().ToString();

    public string StorageBackend => repository.Backend;

    public async Task<IReadOnlyList<Recipe>> ListAsync(string userId, RecipeQuery query, CancellationToken cancellationToken)
    {
        var recipes = await repository.ListByUserAsync(userId, cancellationToken);
        return query.Apply(recipes);
    }

    public Task<Recipe?> GetAsync(string userId, string id, CancellationToken cancellationToken) =>
        repository.GetByIdAsync(userId, id, cancellationToken);

    public async Task<RecipeResult<Recipe>> CreateAsync(string userId, RecipeInput input, CancellationToken cancellationToken)
    {
        // Checked before anything else, so a create without a title says so even when other
        // fields are also wrong.
        if (string.IsNullOrWhiteSpace(input.Title))
        {
            return RecipeResult<Recipe>.Invalid(RecipeRules.TitleRequiredMessage);
        }

        var built = RecipeBuilder.Build(input, userId, existing: null, NewId, clock.GetUtcNow());
        if (!built.IsValid)
        {
            return RecipeResult<Recipe>.Invalid(built.Error);
        }

        return RecipeResult<Recipe>.Ok(await repository.UpsertAsync(built.Recipe, cancellationToken));
    }

    public async Task<RecipeResult<Recipe>> UpdateAsync(
        string userId,
        string id,
        RecipeInput input,
        CancellationToken cancellationToken)
    {
        var existing = await repository.GetByIdAsync(userId, id, cancellationToken);
        if (existing is null)
        {
            return RecipeResult<Recipe>.NotFound();
        }

        var built = RecipeBuilder.Build(input, userId, existing, NewId, clock.GetUtcNow());
        if (!built.IsValid)
        {
            return RecipeResult<Recipe>.Invalid(built.Error);
        }

        return RecipeResult<Recipe>.Ok(await repository.UpsertAsync(built.Recipe, cancellationToken));
    }

    public Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken) =>
        repository.DeleteAsync(userId, id, cancellationToken);

    /// <summary>
    /// Imports up to <see cref="MaxImportCount"/> recipes. Entries that are not objects or have no
    /// title are skipped. Every entry is validated before any is saved, so one bad entry cannot
    /// leave a half-done import behind; the error names the entry (1-based) so the user can fix
    /// the file.
    /// </summary>
    public async Task<RecipeResult<IReadOnlyList<Recipe>>> ImportAsync(
        string userId,
        IReadOnlyList<RecipeInput?> inputs,
        CancellationToken cancellationToken)
    {
        var now = clock.GetUtcNow();
        var toSave = new List<Recipe>();
        foreach (var (input, index) in inputs.Take(MaxImportCount).Select((input, index) => (input, index)))
        {
            if (input is null || string.IsNullOrWhiteSpace(input.Title))
            {
                continue;
            }

            var built = RecipeBuilder.Build(input, userId, existing: null, NewId, now);
            if (!built.IsValid)
            {
                return RecipeResult<IReadOnlyList<Recipe>>.Invalid($"Recipe {index + 1}: {built.Error}");
            }

            toSave.Add(built.Recipe);
        }

        var imported = new List<Recipe>(toSave.Count);
        foreach (var recipe in toSave)
        {
            imported.Add(await repository.UpsertAsync(recipe, cancellationToken));
        }

        return RecipeResult<IReadOnlyList<Recipe>>.Ok(imported);
    }
}
