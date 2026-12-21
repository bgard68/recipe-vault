using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// Cosmos DB (the emulator) against <see cref="RecipeRepositoryContract"/>, the same assertions the
/// in-memory fake and the local-file store pass. The store is wrapped at its boundary as the app
/// registers it (<see cref="CosmosFailureTranslatingRecipeRepository"/>), so this is what ships.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosRecipeRepositoryContractTests(CosmosEmulatorFixture fixture) : RecipeRepositoryContract
{
    protected override IRecipeRepository Store { get; } = new CosmosFailureTranslatingRecipeRepository(fixture.Repository());

    /// <summary>The samples marker and an Idempotency-Key record, both in the user's partition.</summary>
    protected override async Task<IReadOnlyList<string>> AddNonRecipeRecordsAsync(string userId)
    {
        var ids = (await base.AddNonRecipeRecordsAsync(userId)).ToList();
        var record = new IdempotencyRecord(
            IdempotencyKey.RecordId(userId, IdempotentOperation.Create, "contract-key-00000001"),
            userId,
            "create",
            "hash",
            IdempotencyRecord.Pending,
            DateTimeOffset.UtcNow,
            DateTimeOffset.UtcNow);
        Assert.NotNull(await fixture.IdempotencyStore().TryCreateAsync(record, None));
        ids.Add(record.Id);
        return ids;
    }
}
