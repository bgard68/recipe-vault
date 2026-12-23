using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The clean-up after a delete meets a throttled store. "Throttled" (a 429) tells the web app that
/// nothing was deleted, so it is only said when that is so.
/// </summary>
public sealed class ThrottledDeleteTests : SharingTestBase
{
    private static readonly RecipeStoreException Throttled =
        new(RecipeStoreFailureKind.Throttled, TimeSpan.FromSeconds(2), "activity-1", new IOException("Simulated."));

    private async Task Delete(bool conditional)
    {
        if (conditional)
        {
            var version = (await _recipes.GetForUpdateAsync(Me, Id, None))?.Version ?? "\"gone\"";
            await _deletion.DeleteIfMatchAsync(Me, Id, version, None);
        }
        else
        {
            await _deletion.DeleteAsync(Me, Id, None);
        }
    }

    /// <summary>Whichever store call of the clean-up is throttled, the read of the share record included.</summary>
    [Theory]
    [InlineData(false, 1)]
    [InlineData(false, 2)]
    [InlineData(false, 3)]
    [InlineData(true, 1)]
    [InlineData(true, 2)]
    [InlineData(true, 3)]
    public async Task After_the_recipe_was_deleted_it_is_unavailable_and_a_repeat_finishes(bool conditional, int throttledCall)
    {
        await TurnOn();
        _shares.ResetCalls();
        _shares.Before = call => call == throttledCall ? Task.FromException(Throttled) : Task.CompletedTask;

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => Delete(conditional));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.Equal("activity-1", error.ActivityId);
        Assert.Same(Throttled, error.InnerException);
        Assert.Empty(_recipes.All);

        _shares.Before = null;
        await Delete(conditional);
        AssertNothingLeft();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Of_a_recipe_that_was_already_gone_it_stays_throttled(bool conditional)
    {
        _recipes.Remove(Me, Id);
        _shares.Before = _ => Task.FromException(Throttled);

        Assert.Same(Throttled, await Assert.ThrowsAsync<RecipeStoreException>(() => Delete(conditional)));
    }
}
