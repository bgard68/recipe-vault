using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// Cosmos DB (the emulator) against <see cref="PagingAndErasureContract"/>, the same assertions the
/// in-memory fakes and the local-file stores pass, with the stores as the app registers them.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosPagingAndErasureContractTests(CosmosEmulatorFixture fixture) : PagingAndErasureContract
{
    private readonly CosmosUserDataEraser _eraser = new(fixture.Container);

    protected override IRecipeRepository Store { get; } = new CosmosFailureTranslatingRecipeRepository(fixture.Repository());

    protected override IRecipePageReader Pages { get; } = new CosmosRecipePages(fixture.Container);

    protected override IRecipeEraser RecipeEraser => _eraser;

    protected override IIdempotencyStore KeyStore { get; } = new CosmosFailureTranslatingIdempotencyStore(fixture.IdempotencyStore());

    protected override IIdempotencyEraser KeyEraser => _eraser;

    protected override bool PagesCanBeShort => true;
}
