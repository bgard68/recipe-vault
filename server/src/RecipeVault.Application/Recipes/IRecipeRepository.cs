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
    /// The recipe with its current version, for <see cref="ReplaceAsync"/> and for the ETag of a
    /// read; null when the user has no recipe with that id.
    /// </summary>
    Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken);

    /// <summary>Inserts or replaces the recipe and returns what was stored, with its new version.</summary>
    Task<VersionedRecipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken);

    /// <summary>
    /// Replaces the recipe only if the stored one is still at <paramref name="version"/> (from
    /// <see cref="GetForUpdateAsync"/>), and returns the new version. Never re-creates a recipe
    /// that was deleted meanwhile.
    /// </summary>
    Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, CancellationToken cancellationToken);

    /// <summary>
    /// Saves new recipes, all owned by <paramref name="userId"/>, atomically: all of them or none.
    /// At most <see cref="RecipeService.MaxImportCount"/> per call.
    /// </summary>
    Task<IReadOnlyList<Recipe>> AddRangeAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken);

    /// <summary>
    /// Saves new recipes, all owned by <paramref name="userId"/>, atomically and only if none of
    /// their ids exists yet: the saved recipes with their versions, or null (nothing written) when
    /// any id is already taken. For keyed (Idempotency-Key) writes, whose ids are derived from
    /// the key, so "taken" means an earlier attempt of the same request already saved them.
    /// At most <see cref="RecipeService.MaxImportCount"/> per call.
    /// </summary>
    Task<IReadOnlyList<VersionedRecipe>?> AddRangeIfAbsentAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken);

    /// <summary>
    /// The user's recipes with the given ids, in the order of <paramref name="ids"/>; ids the user
    /// no longer has are left out. At most <see cref="RecipeService.MaxImportCount"/> ids.
    /// </summary>
    Task<IReadOnlyList<Recipe>> GetManyAsync(string userId, IReadOnlyList<string> ids, CancellationToken cancellationToken);

    /// <summary>False when the user has no recipe with that id.</summary>
    Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken);

    /// <summary>
    /// Deletes the recipe only if the stored one is still at <paramref name="version"/>, as one
    /// conditional write: <see cref="DeleteStatus.Conflict"/> (nothing deleted) when it is not.
    /// </summary>
    Task<DeleteStatus> DeleteIfMatchAsync(string userId, string id, string version, CancellationToken cancellationToken);

    /// <summary>
    /// Gives the user the sample recipes once per account. When the user's "samples added" marker
    /// is absent, atomically records it and adds each sample the user does not already have (an
    /// existing recipe with a sample's id is never overwritten), and returns true. When the marker
    /// exists -- including when a concurrent request recorded it first -- changes nothing and
    /// returns false. The marker is what keeps samples the user deleted from coming back.
    /// </summary>
    Task<bool> SeedSamplesOnceAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken);

    /// <summary>
    /// Inserts or replaces the given samples, all owned by <paramref name="userId"/>, and records
    /// the user's "samples added" marker, atomically.
    /// </summary>
    Task RestoreSamplesAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken);
}

/// <summary>The storage names reported to the frontend (health, auth status, recipe list).</summary>
public static class StorageBackends
{
    public const string Cosmos = "cosmos";
    public const string LocalFile = "local-file";
}
