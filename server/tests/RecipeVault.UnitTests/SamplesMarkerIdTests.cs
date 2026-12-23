using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The "samples added" marker's id is refused with anything after it, like the other reserved ids:
/// a '#' or '?' in an id could otherwise reach the marker itself through the store's own URL.
/// The repository has no container here, so an id it did not refuse outright would throw.
/// </summary>
public sealed class SamplesMarkerIdTests
{
    [Theory]
    [InlineData("samples-marker")]
    [InlineData("samples-marker#x")]
    [InlineData("samples-marker?x=1")]
    public async Task The_recipe_repository_refuses_the_marker_before_it_asks_the_store(string id)
    {
        var repository = new CosmosRecipeRepository(null!, TimeProvider.System);
        var recipe = InMemoryRecipeRepository.Sample("u", id, "Overwrite");

        Assert.Null(await repository.GetForUpdateAsync("u", id, CancellationToken.None));
        Assert.Equal(ReplaceStatus.NotFound, (await repository.ReplaceAsync(recipe, "\"any\"", CancellationToken.None)).Status);
        Assert.False(await repository.DeleteAsync("u", id, CancellationToken.None));
        Assert.Equal(DeleteStatus.NotFound, await repository.DeleteIfMatchAsync("u", id, "\"any\"", CancellationToken.None));
        await Assert.ThrowsAsync<ArgumentException>(() => repository.UpsertAsync(recipe, CancellationToken.None));
    }
}
