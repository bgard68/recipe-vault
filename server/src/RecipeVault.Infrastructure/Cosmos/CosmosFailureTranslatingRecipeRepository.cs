using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The Cosmos DB recipe store's boundary: every call goes to <paramref name="inner"/>, and a
/// throttled or unavailable store comes out as <see cref="RecipeStoreException"/>
/// (<see cref="CosmosStoreFailures"/>), so nothing above Infrastructure handles a Cosmos SDK type.
/// Results, other exceptions and cancellation pass through unchanged.
/// </summary>
public sealed class CosmosFailureTranslatingRecipeRepository(IRecipeRepository inner) : IRecipeRepository
{
    public string Backend => inner.Backend;

    public Task<IReadOnlyList<Recipe>> ListByUserAsync(string userId, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.ListByUserAsync(userId, cancellationToken));

    public Task<IReadOnlyList<VersionedRecipe>> ListVersionedByUserAsync(string userId, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.ListVersionedByUserAsync(userId, cancellationToken));

    public Task<int> CountByUserAsync(string userId, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.CountByUserAsync(userId, cancellationToken));

    public Task<Recipe?> GetByIdAsync(string userId, string id, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.GetByIdAsync(userId, id, cancellationToken));

    public Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.GetForUpdateAsync(userId, id, cancellationToken));

    public Task<VersionedRecipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.UpsertAsync(recipe, cancellationToken));

    public Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.ReplaceAsync(recipe, version, cancellationToken));

    public Task<IReadOnlyList<VersionedRecipe>> AddRangeAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.AddRangeAsync(userId, recipes, cancellationToken));

    public Task<IReadOnlyList<VersionedRecipe>?> AddRangeIfAbsentAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.AddRangeIfAbsentAsync(userId, recipes, cancellationToken));

    public Task<IReadOnlyList<VersionedRecipe>> GetManyAsync(string userId, IReadOnlyList<string> ids, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.GetManyAsync(userId, ids, cancellationToken));

    public Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.DeleteAsync(userId, id, cancellationToken));

    public Task<DeleteStatus> DeleteIfMatchAsync(string userId, string id, string version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.DeleteIfMatchAsync(userId, id, version, cancellationToken));

    public Task<bool> SeedSamplesOnceAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.SeedSamplesOnceAsync(userId, samples, cancellationToken));

    public Task<IReadOnlyList<VersionedRecipe>> RestoreSamplesAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.RestoreSamplesAsync(userId, samples, cancellationToken));
}
