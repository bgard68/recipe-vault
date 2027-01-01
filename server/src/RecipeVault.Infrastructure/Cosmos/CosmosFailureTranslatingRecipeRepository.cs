using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The Cosmos DB recipe store's boundary: every call goes to <paramref name="inner"/>, and a
/// throttled or unavailable store comes out as <see cref="RecipeStoreException"/>
/// (<see cref="CosmosStoreFailures"/>), so nothing above Infrastructure handles a Cosmos SDK type.
/// So does a store that does not answer in time (<see cref="CosmosCallLimit"/>).
/// Results, other exceptions and cancellation pass through unchanged.
/// <para>
/// The three calls that may read up to all of a user's recipes, page by page, are only translated
/// here: <see cref="CosmosVersionedQuery"/> holds each of their pages to the limit.
/// </para>
/// </summary>
public sealed class CosmosFailureTranslatingRecipeRepository(IRecipeRepository inner, TimeProvider? clock = null) : IRecipeRepository
{
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    public string Backend => inner.Backend;

    public Task<IReadOnlyList<VersionedRecipe>> ListVersionedByUserAsync(string userId, CancellationToken cancellationToken) =>
        CosmosStoreFailures.TranslateAsync(() => inner.ListVersionedByUserAsync(userId, cancellationToken));

    public Task<int> CountByUserAsync(string userId, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.CountByUserAsync(userId, token), _clock, cancellationToken);

    // Has a default in the interface, which would skip the inner store's own way of doing it.
    public Task<bool> HoldsMoreThanAsync(string userId, long bytes, IReadOnlySet<string> exceptIds, CancellationToken cancellationToken) =>
        CosmosStoreFailures.TranslateAsync(() => inner.HoldsMoreThanAsync(userId, bytes, exceptIds, cancellationToken));

    public Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.GetForUpdateAsync(userId, id, token), _clock, cancellationToken);

    public Task<VersionedRecipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.UpsertAsync(recipe, token), _clock, cancellationToken);

    public Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.ReplaceAsync(recipe, version, token), _clock, cancellationToken);

    public Task<IReadOnlyList<VersionedRecipe>> AddRangeAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.AddRangeAsync(userId, recipes, token), _clock, cancellationToken);

    public Task<IReadOnlyList<VersionedRecipe>?> AddRangeIfAbsentAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.AddRangeIfAbsentAsync(userId, recipes, token), _clock, cancellationToken);

    public Task<IReadOnlyList<VersionedRecipe>> GetManyAsync(string userId, IReadOnlyList<string> ids, CancellationToken cancellationToken) =>
        CosmosStoreFailures.TranslateAsync(() => inner.GetManyAsync(userId, ids, cancellationToken));

    public Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.DeleteAsync(userId, id, token), _clock, cancellationToken);

    public Task<DeleteStatus> DeleteIfMatchAsync(string userId, string id, string version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.DeleteIfMatchAsync(userId, id, version, token), _clock, cancellationToken);

    public Task<bool> SeedSamplesOnceAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.SeedSamplesOnceAsync(userId, samples, token), _clock, cancellationToken);

    // Has a default in the interface, which would load the samples on every list.
    public Task<bool> SeedSamplesOnceAsync(
        string userId, Func<CancellationToken, Task<IReadOnlyList<Recipe>>> loadSamples, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.SeedSamplesOnceAsync(userId, loadSamples, token), _clock, cancellationToken);

    public Task<IReadOnlyList<VersionedRecipe>> RestoreSamplesAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.RestoreSamplesAsync(userId, samples, token), _clock, cancellationToken);
}
