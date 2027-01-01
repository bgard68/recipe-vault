using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// <see cref="IRecipeRepository.GetVersionAsync"/> has a default, which the Cosmos DB boundary does not
/// replace. It runs on the boundary itself and so goes through the boundary's own read: a failure is
/// translated and the time limit holds, as for every other call.
/// </summary>
public sealed class RecipeVersionReadTests
{
    private static readonly CancellationToken None = CancellationToken.None;

    [Fact]
    public async Task The_version_is_read_through_the_boundary()
    {
        var inner = new InMemoryRecipeRepository();
        inner.Add(InMemoryRecipeRepository.Sample("u", "r-0"));
        IRecipeRepository boundary = new CosmosFailureTranslatingRecipeRepository(inner);

        var version = await boundary.GetVersionAsync("u", "r-0", None);

        Assert.NotNull(version);
        Assert.Equal((await inner.GetForUpdateAsync("u", "r-0", None))!.Version, version);
        Assert.Null(await boundary.GetVersionAsync("u", "gone", None));
    }

    [Fact]
    public async Task A_failure_of_the_store_is_translated()
    {
        var thrown = new HttpRequestException("secret-host refused");
        IRecipeRepository boundary = new CosmosFailureTranslatingRecipeRepository(new InMemoryRecipeRepository { FailWith = thrown });

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => boundary.GetVersionAsync("u", "r-0", None));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.Same(thrown, error.InnerException);
    }

    [Fact]
    public async Task A_store_that_does_not_answer_is_given_up_on()
    {
        var clock = new FakeTimeProvider();
        var (inner, calls) = UnansweredCalls.Of<IRecipeRepository>();
        IRecipeRepository boundary = new CosmosFailureTranslatingRecipeRepository(inner, clock);

        var call = boundary.GetVersionAsync("u", "r-0", None);
        await calls.Reached;
        clock.Advance(CosmosCallLimit.MaxTime);

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => call.WaitAsync(TimeSpan.FromSeconds(30)));
        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.True(calls.Token.IsCancellationRequested);
    }
}
