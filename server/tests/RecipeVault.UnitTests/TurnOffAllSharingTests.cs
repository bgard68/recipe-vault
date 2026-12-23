using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Turning off every link of one user: a failure part-way, a repeat, and requests that share
/// recipes while it runs.
/// </summary>
public sealed class TurnOffAllSharingTests : SharingTestBase
{
    private const string Second = "r-2";

    private async Task<(string First, string Second)> ShareTwo()
    {
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, Second));
        return (await TurnOn(), await TurnOn(Second));
    }

    [Fact]
    public async Task It_ends_every_link_and_can_be_repeated()
    {
        var (first, second) = await ShareTwo();

        await _sharing.TurnOffAllAsync(Me, None);
        await _sharing.TurnOffAllAsync(Me, None);

        Assert.False(await Works(first));
        Assert.False(await Works(second));
        AssertNothingLeft();
    }

    /// <summary>Whichever store call fails: no lookup is lost, and the same request again finishes the job.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_failure_part_way_is_reported_and_a_repeat_finishes(bool afterWriting)
    {
        var failures = 0;
        for (var call = 1; ; call++)
        {
            var test = new TurnOffAllSharingTests();
            await test.ShareTwo();
            var failed = await test.FailsAt(call, afterWriting, () => test._sharing.TurnOffAllAsync(Me, None));
            test.AssertNoLostLookup();
            if (!failed)
            {
                test.AssertNothingLeft();
                break;
            }

            failures++;
            await test._sharing.TurnOffAllAsync(Me, None);
            test.AssertNothingLeft();
        }

        // At least the list, and the read and two deletes of each of the two links.
        Assert.True(failures >= 7, $"Only {failures} store calls were tried.");
    }

    [Fact]
    public async Task A_link_made_after_the_links_were_listed_is_ended_too()
    {
        await TurnOn();
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, Second));
        var during = string.Empty;
        _shares.ResetCalls();
        _shares.After = async call =>
        {
            if (call == 1)
            {
                during = await TurnOn(Second);
            }
        };

        await _sharing.TurnOffAllAsync(Me, None);

        Assert.NotEmpty(during);
        Assert.False(await Works(during));
        AssertNothingLeft();
    }

    /// <summary>One recipe that another request keeps sharing must not keep the others' links alive.</summary>
    [Fact]
    public async Task It_says_try_again_when_one_link_keeps_coming_back_but_ends_the_others()
    {
        var (_, second) = await ShareTwo();
        var busy = false;
        _shares.Before = async _ =>
        {
            if (!busy)
            {
                busy = true;
                await _sharing.TurnOnAsync(Me, Id, None);
                busy = false;
            }
        };

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => _sharing.TurnOffAllAsync(Me, None));

        _shares.Before = null;
        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.False(await Works(second));
        Assert.Equal(Id, Assert.Single(_shares.Shares).RecipeId);
    }
}
