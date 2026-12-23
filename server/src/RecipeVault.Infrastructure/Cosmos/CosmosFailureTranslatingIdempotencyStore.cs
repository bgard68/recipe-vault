using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The Cosmos DB Idempotency-Key store's boundary, as <see cref="CosmosFailureTranslatingRecipeRepository"/>
/// is the recipe store's: a throttled or unavailable store comes out as <see cref="RecipeStoreException"/>,
/// and so does one that does not answer in time (<see cref="CosmosCallLimit"/>).
/// </summary>
public sealed class CosmosFailureTranslatingIdempotencyStore(IIdempotencyStore inner, TimeProvider? clock = null) : IIdempotencyStore
{
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    public Task<string?> TryCreateAsync(IdempotencyRecord record, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.TryCreateAsync(record, token), _clock, cancellationToken);

    public Task<VersionedIdempotencyRecord?> GetAsync(string userId, string id, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.GetAsync(userId, id, token), _clock, cancellationToken);

    public Task<string?> TryReplaceAsync(IdempotencyRecord record, string version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.TryReplaceAsync(record, version, token), _clock, cancellationToken);

    public Task ReleaseAsync(string userId, string id, string version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(token => inner.ReleaseAsync(userId, id, version, token), _clock, cancellationToken);
}
