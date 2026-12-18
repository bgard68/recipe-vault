using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// Where recipes are kept. Every call is scoped to one user: a recipe is only ever read, replaced
/// or deleted together with its owner's id (the Cosmos partition key).
/// </summary>
public interface IRecipeRepository
{
    /// <summary>Which store this is: <see cref="StorageBackends.Cosmos"/> or <see cref="StorageBackends.LocalFile"/>.</summary>
    string Backend { get; }

    /// <summary>The user's recipes, most recently updated first.</summary>
    Task<IReadOnlyList<Recipe>> ListByUserAsync(string userId, CancellationToken cancellationToken);

    Task<Recipe?> GetByIdAsync(string userId, string id, CancellationToken cancellationToken);

    /// <summary>
    /// The recipe with its current version, for <see cref="ReplaceAsync"/>; null when the user has
    /// no recipe with that id.
    /// </summary>
    Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken);

    /// <summary>Inserts or replaces the recipe and returns what was stored.</summary>
    Task<Recipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken);

    /// <summary>
    /// Replaces the recipe only if the stored one is still at <paramref name="version"/> (from
    /// <see cref="GetForUpdateAsync"/>). Never re-creates a recipe that was deleted meanwhile.
    /// </summary>
    Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, CancellationToken cancellationToken);

    /// <summary>
    /// Saves new recipes, all owned by <paramref name="userId"/>, atomically: all of them or none.
    /// At most <see cref="RecipeService.MaxImportCount"/> per call.
    /// </summary>
    Task<IReadOnlyList<Recipe>> AddRangeAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken);

    /// <summary>False when the user has no recipe with that id.</summary>
    Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken);
}

/// <summary>The storage names reported to the frontend (health, auth status, recipe list).</summary>
public static class StorageBackends
{
    public const string Cosmos = "cosmos";
    public const string LocalFile = "local-file";
}
