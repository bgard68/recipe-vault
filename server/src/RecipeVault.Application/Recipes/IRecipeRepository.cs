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

    /// <summary>Inserts or replaces the recipe and returns what was stored.</summary>
    Task<Recipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken);

    /// <summary>False when the user has no recipe with that id.</summary>
    Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken);
}

/// <summary>The storage names reported to the frontend (health, auth status, recipe list).</summary>
public static class StorageBackends
{
    public const string Cosmos = "cosmos";
    public const string LocalFile = "local-file";
}
