using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The Cosmos DB Idempotency-Key store's boundary, as <see cref="CosmosFailureTranslatingRecipeRepository"/>
/// is the recipe store's: a throttled or unavailable store comes out as <see cref="RecipeStoreException"/>.
/// </summary>
public sealed class CosmosFailureTranslatingIdempotencyStore(IIdempotencyStore inner) : IIdempotencyStore
{
    public Task<string?> TryCreateAsync(IdempotencyRecord record, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.TryCreateAsync(record, cancellationToken));

    public Task<VersionedIdempotencyRecord?> GetAsync(string userId, string id, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.GetAsync(userId, id, cancellationToken));

    public Task<string?> TryReplaceAsync(IdempotencyRecord record, string version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.TryReplaceAsync(record, version, cancellationToken));

    public Task ReleaseAsync(string userId, string id, string version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(() => inner.ReleaseAsync(userId, id, version, cancellationToken));
}
