using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// Where recipes are kept. Every call is scoped to one user: a recipe is only ever read, replaced
/// or deleted together with its owner's id (the Cosmos partition key).
/// </summary>
public interface IRecipeRepository
{
    /// <summary>Which store this is: one of the names in <see cref="StorageBackends"/>.</summary>
    string Backend { get; }

    /// <summary>
    /// The user's recipes, most recently updated first, each with its current version: the same
    /// version <see cref="GetForUpdateAsync"/> gives for that recipe.
    /// </summary>
    Task<IReadOnlyList<VersionedRecipe>> ListVersionedByUserAsync(string userId, CancellationToken cancellationToken);

    /// <summary>How many recipes the user has (not counting the store's own marker or key records).</summary>
    Task<int> CountByUserAsync(string userId, CancellationToken cancellationToken);

    /// <summary>
    /// True when the user's recipes, leaving out those with an id in <paramref name="exceptIds"/>,
    /// take more than <paramref name="bytes"/> together (<see cref="RecipeStorageLimit.StoredSizeOf"/>).
    /// Reads the recipes themselves, so it is for the rare save that needs it. This one lists them
    /// all at once; a store that can read them in parts should do that instead.
    /// </summary>
    async Task<bool> HoldsMoreThanAsync(string userId, long bytes, IReadOnlySet<string> exceptIds, CancellationToken cancellationToken) =>
        (await ListVersionedByUserAsync(userId, cancellationToken))
            .Where(stored => !exceptIds.Contains(stored.Recipe.Id))
            .Sum(RecipeStorageLimit.StoredSizeOf) > bytes;

    /// <summary>
    /// The recipe with its current version, for <see cref="ReplaceAsync"/> and for the ETag of a
    /// read; null when the user has no recipe with that id.
    /// </summary>
    Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken);

    /// <summary>
    /// Only the version <see cref="GetForUpdateAsync"/> gives, and null when that gives null: to refuse a
    /// change that is for another version. This one reads the recipe for it; a store that can read the
    /// version alone should do that instead.
    /// </summary>
    async Task<string?> GetVersionAsync(string userId, string id, CancellationToken cancellationToken) =>
        (await GetForUpdateAsync(userId, id, cancellationToken))?.Version;

    /// <summary>Inserts or replaces the recipe and returns what was stored, with its new version.</summary>
    Task<VersionedRecipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken);

    /// <summary>
    /// Replaces the recipe only if the stored one is still at <paramref name="version"/> (from
    /// <see cref="GetForUpdateAsync"/>), and returns the new version. Never re-creates a recipe
    /// that was deleted meanwhile. Fields of the stored recipe that this version does not know, because
    /// a newer one wrote them, stay stored: those of the recipe, and those of each ingredient that
    /// still has its id, also when every known field is replaced. The writes that put another recipe
    /// in its place (<see cref="UpsertAsync"/>, <see cref="RestoreSamplesAsync"/>) do not keep them.
    /// </summary>
    Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, CancellationToken cancellationToken);

    /// <summary>
    /// Saves new recipes, all owned by <paramref name="userId"/>, atomically: all of them or none,
    /// and returns them with their versions. At most <see cref="RecipeService.MaxImportCount"/>
    /// per call. A batch too large to save in one step is refused whole, with nothing written.
    /// </summary>
    Task<IReadOnlyList<VersionedRecipe>> AddRangeAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken);

    /// <summary>
    /// Saves new recipes, all owned by <paramref name="userId"/>, atomically and only if none of
    /// their ids exists yet: the saved recipes with their versions, or null (nothing written) when
    /// any id is already taken. For keyed (Idempotency-Key) writes, whose ids are derived from
    /// the key, so "taken" means an earlier attempt of the same request already saved them.
    /// At most <see cref="RecipeService.MaxImportCount"/> per call.
    /// </summary>
    Task<IReadOnlyList<VersionedRecipe>?> AddRangeIfAbsentAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken);

    /// <summary>
    /// The user's recipes with the given ids, with their versions, in the order of
    /// <paramref name="ids"/>; ids the user no longer has are left out. At most
    /// <see cref="RecipeService.MaxImportCount"/> ids.
    /// </summary>
    Task<IReadOnlyList<VersionedRecipe>> GetManyAsync(string userId, IReadOnlyList<string> ids, CancellationToken cancellationToken);

    /// <summary>
    /// False when the user has no recipe with that id. A store that can change recipe and picture in
    /// one step deletes the recipe's own picture (<see cref="Recipe.Photo"/>) with it, here and in
    /// <see cref="DeleteIfMatchAsync"/>; otherwise the caller's clean-up removes it afterwards.
    /// </summary>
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
    /// As above, with samples that take a read of their own. This one reads them every time; a store
    /// should call <paramref name="loadSamples"/> only when the marker is missing, because every list
    /// comes through here. When that fails, nothing is written and the failure reaches the caller.
    /// </summary>
    async Task<bool> SeedSamplesOnceAsync(
        string userId, Func<CancellationToken, Task<IReadOnlyList<Recipe>>> loadSamples, CancellationToken cancellationToken) =>
        await SeedSamplesOnceAsync(userId, await loadSamples(cancellationToken), cancellationToken);

    /// <summary>
    /// Inserts or replaces the given samples, all owned by <paramref name="userId"/>, and records
    /// the user's "samples added" marker, atomically; returns the samples with their versions.
    /// </summary>
    Task<IReadOnlyList<VersionedRecipe>> RestoreSamplesAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken);
}

/// <summary>The storage names reported to the frontend (health, auth status, recipe list).</summary>
public static class StorageBackends
{
    public const string Cosmos = "cosmos";
    public const string Postgres = "postgres";
    public const string LocalFile = "local-file";
}
