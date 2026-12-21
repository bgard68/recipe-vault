using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// <see cref="RecipePageService"/> around the store's page: what it does with a store token it
/// cannot hand to a client.
/// </summary>
public sealed class RecipePageServiceTests
{
    /// <summary>A page reader that answers every read with no recipes and the given next token.</summary>
    private sealed class FixedTokenPages(string nextToken) : IRecipePageReader
    {
        public Task<RecipePage?> ReadPageAsync(string userId, RecipeQuery query, int limit, string? storeToken, CancellationToken cancellationToken) =>
            Task.FromResult<RecipePage?>(new RecipePage([], nextToken));
    }

    private static RecipePageService Service(string nextToken) =>
        new(new InMemoryRecipeRepository(), new FixedTokenPages(nextToken), new TestSampleRecipes(), TimeProvider.System);

    [Fact]
    public async Task A_store_token_too_long_to_hand_out_is_a_store_failure_not_a_500_or_a_list_that_ends_early()
    {
        var service = Service(new string('A', RecipePageToken.MaxLength));

        var error = await Assert.ThrowsAsync<RecipeStoreException>(
            () => service.ListPageAsync("user-a", RecipeQuery.None, 10, null, CancellationToken.None));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.Contains("too long", error.InnerException!.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_store_token_too_long_to_hand_out_carries_its_length_the_cap_and_the_limit_but_not_the_token()
    {
        var token = "TOKENTEXT" + new string('A', RecipePageToken.MaxLength);
        var service = Service(token);

        var error = await Assert.ThrowsAsync<RecipeStoreException>(
            () => service.ListPageAsync("user-a", RecipeQuery.None, 37, null, CancellationToken.None));

        var tooLong = Assert.IsType<RecipePageTokenTooLongException>(error.InnerException);
        Assert.Equal(token.Length, tooLong.TokenLength);
        Assert.Equal(RecipePageToken.MaxLength, tooLong.MaxLength);
        Assert.Equal(37, tooLong.Limit);
        Assert.DoesNotContain("TOKENTEXT", tooLong.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_store_token_that_fits_is_handed_out_wrapped()
    {
        var page = await Service("12").ListPageAsync("user-a", RecipeQuery.None, 10, null, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Ok, page.Status);
        Assert.Equal("12", RecipePageToken.Unwrap(page.Value!.ContinuationToken!, "user-a", RecipeQuery.None));
    }
}
