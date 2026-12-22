using RecipeVault.Application.Account;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Sharing when something goes wrong: a failure at every single store call of every operation, and
/// another request at every point of one that is running.
/// </summary>
public sealed class RecipeSharingFailureTests : SharingTestBase
{
    /// <summary>
    /// Runs <paramref name="scenario"/> once for each store call its operation makes, and once more
    /// past the last, each on fresh stores. The scenario says whether the call was reached.
    /// </summary>
    private static async Task AtEveryCall(Func<RecipeSharingFailureTests, int, Task<bool>> scenario)
    {
        var call = 1;
        while (await scenario(new RecipeSharingFailureTests(), call))
        {
            call++;
            Assert.True(call < 50, "The operation never ran to its end.");
        }

        Assert.True(call > 2, $"Only {call - 1} calls were reached: the scenario does not test what it says.");
    }

    /// <summary>Runs the operation with <paramref name="other"/> happening just before its nth store call.</summary>
    private async Task<bool> With(int call, Func<Task> other, Func<Task> operation)
    {
        var reached = false;
        _shares.ResetCalls();
        _shares.Before = async number =>
        {
            if (number == call && !reached)
            {
                reached = true;
                _shares.Before = null;
                await other();
            }
        };
        await operation();
        _shares.Before = null;
        return reached;
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task Replacing_a_link_can_fail_at_any_call_and_be_repeated(bool afterWriting) =>
        AtEveryCall(async (t, call) =>
        {
            var old = await t.TurnOn();
            var failed = await t.FailsAt(call, afterWriting, () => t._sharing.TurnOnAsync(Me, Id, None));
            t.AssertNoLostLookup();

            // Never "off" after a failure: the old link may still work, or a new one nobody received.
            Assert.True(await t._sharing.IsSharedAsync(Me, Id, None));

            var current = await t.TurnOn();
            Assert.False(await t.Works(old));
            Assert.True(await t.Works(current));
            t.AssertNoLostLookup();
            Assert.Single(t._shares.Lookups, l => !l.Pending);

            await t._sharing.TurnOffAsync(Me, Id, None);
            Assert.Empty(t._shares.Shares);
            Assert.All(t._shares.Lookups, l => Assert.True(l.Pending));
            return failed;
        });

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task Turning_off_can_fail_at_any_call_and_be_repeated(bool afterWriting) =>
        AtEveryCall(async (t, call) =>
        {
            var token = await t.TurnOn();
            var failed = await t.FailsAt(call, afterWriting, () => t._sharing.TurnOffAsync(Me, Id, None));
            t.AssertNoLostLookup();

            await t._sharing.TurnOffAsync(Me, Id, None);
            Assert.False(await t.Works(token));
            t.AssertNothingLeft();
            return failed;
        });

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task Deleting_a_shared_recipe_can_fail_at_any_call_and_be_repeated(bool afterWriting) =>
        AtEveryCall(async (t, call) =>
        {
            var token = await t.TurnOn();
            var failed = await t.FailsAt(call, afterWriting, () => t._deletion.DeleteAsync(Me, Id, None));
            Assert.False(await t.Works(token));
            t.AssertNoLostLookup();

            Assert.False(await t._deletion.DeleteAsync(Me, Id, None));
            t.AssertNothingLeft();
            return failed;
        });

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task Resetting_shared_samples_can_fail_at_any_call_and_be_repeated(bool afterWriting) =>
        AtEveryCall(async (t, call) =>
        {
            await t.AddSamples();
            string[] tokens = [await t.TurnOn("seed-1"), await t.TurnOn("seed-2")];
            var failed = await t.FailsAt(call, afterWriting, () => t.Reset());
            Assert.False(await t.Works(tokens[0]));
            Assert.False(await t.Works(tokens[1]));
            t.AssertNoLostLookup();

            Assert.Equal(RecipeResultStatus.Ok, (await t.Reset()).Status);
            t.AssertNothingLeft();
            return failed;
        });

    /// <summary>
    /// The new link is for the sample as it is now, also when yet another reset came in between, so
    /// the clean-up of the first reset must not end it.
    /// </summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task A_link_made_while_a_reset_is_finishing_keeps_working(bool afterAnotherReset) =>
        AtEveryCall(async (t, call) =>
        {
            await t.AddSamples();
            var old = await t.TurnOn("seed-1");
            string? made = null;
            var reached = await t.With(
                call,
                async () =>
                {
                    if (afterAnotherReset)
                    {
                        await t.Reset();
                    }

                    made = await t.TurnOn("seed-1");
                },
                () => t.Reset());

            Assert.False(await t.Works(old));
            t.AssertNoLostLookup();
            if (reached)
            {
                Assert.True(await t.Works(made!));
                Assert.Single(t._shares.Lookups);
            }
            else
            {
                t.AssertNothingLeft();
            }

            return reached;
        });

    [Fact]
    public Task Resetting_a_sample_while_it_is_being_shared_leaves_nothing() =>
        AtEveryCall(async (t, call) =>
        {
            await t.AddSamples();
            ShareLinkResult result = null!;
            var reached = await t.With(
                call,
                () => t.Reset(),
                async () => result = await t._sharing.TurnOnAsync(Me, "seed-1", None));
            if (reached)
            {
                Assert.Null(result.Token);
                t.AssertNothingLeft();
            }

            return reached;
        });

    [Fact]
    public async Task A_caller_who_hangs_up_after_the_samples_were_reset_leaves_no_records()
    {
        await AddSamples();
        await TurnOn("seed-1");
        using var request = new CancellationTokenSource();
        _shares.ResetCalls();
        _shares.Before = _ => request.CancelAsync();

        await Reset(request.Token);

        Assert.True(request.IsCancellationRequested);
        AssertNothingLeft();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task Deleting_all_data_can_fail_at_any_call_and_be_repeated(bool afterWriting) =>
        AtEveryCall(async (t, call) =>
        {
            t._recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2"));
            t._recipes.Add(InMemoryRecipeRepository.Sample("someone-else", "r-9"));
            string[] tokens = [await t.TurnOn(), await t.TurnOn("r-2")];
            var theirs = (await t._sharing.TurnOnAsync("someone-else", "r-9", None)).Token!;
            var failed = await t.FailsAt(call, afterWriting, () => t._userData.DeleteAsync(Me, UserDataParts.Recipes, None));
            t.AssertNoLostLookup();

            await t._userData.DeleteAsync(Me, UserDataParts.Recipes, None);
            Assert.All(tokens, token => Assert.False(t.Works(token).GetAwaiter().GetResult()));
            Assert.True(await t.Works(theirs));
            Assert.Equal("someone-else", Assert.Single(t._shares.Shares).UserId);
            Assert.Single(t._shares.Lookups);
            return failed;
        });

    [Fact]
    public async Task Deleting_only_the_meal_plan_and_the_shopping_list_leaves_the_links_working()
    {
        var token = await TurnOn();

        await _userData.DeleteAsync(Me, UserDataParts.MealPlan | UserDataParts.ShoppingList, None);

        Assert.True(await Works(token));
    }

    [Fact]
    public async Task Deleting_all_data_ends_the_links_before_it_deletes_a_recipe()
    {
        var token = await TurnOn();
        _recipes.FailWith = new IOException("Simulated.");

        await Assert.ThrowsAsync<IOException>(() => _userData.DeleteAsync(Me, UserDataParts.Recipes, None));

        _recipes.FailWith = null;
        Assert.Single(_recipes.All);
        Assert.False(await Works(token));
        AssertNothingLeft();
    }

    /// <summary>One link works afterwards: that of the request that answered last, or the other's when it was refused.</summary>
    [Fact]
    public Task Two_replacements_at_once_leave_exactly_one_working_link() =>
        AtEveryCall(async (t, call) =>
        {
            var old = await t.TurnOn();
            ShareLinkResult inner = null!, outer = null!;
            var reached = await t.With(
                call,
                async () => inner = await t._sharing.TurnOnAsync(Me, Id, None),
                async () => outer = await t._sharing.TurnOnAsync(Me, Id, None));

            Assert.False(await t.Works(old));
            if (reached)
            {
                Assert.Equal(ShareLinkStatus.Created, inner.Status);
                Assert.Equal(outer.Status == ShareLinkStatus.Conflict, await t.Works(inner.Token!));
            }

            Assert.Equal(outer.Status == ShareLinkStatus.Created, outer.Token is not null && await t.Works(outer.Token));
            t.AssertNoLostLookup();
            Assert.Single(t._shares.Lookups);
            return reached;
        });

    [Fact]
    public Task Turning_off_during_a_replacement_never_leaves_the_old_link_or_a_lost_lookup() =>
        AtEveryCall(async (t, call) =>
        {
            var old = await t.TurnOn();
            ShareLinkResult result = null!;
            var reached = await t.With(
                call,
                async () =>
                {
                    await t._sharing.TurnOffAsync(Me, Id, None);
                    Assert.False(await t.Works(old));
                },
                async () => result = await t._sharing.TurnOnAsync(Me, Id, None));

            Assert.False(await t.Works(old));
            t.AssertNoLostLookup();
            if (result.Status == ShareLinkStatus.Created)
            {
                Assert.True(await t.Works(result.Token!));
            }
            else
            {
                t.AssertNothingLeft();
            }

            return reached;
        });

    [Fact]
    public Task Deleting_the_recipe_while_it_is_being_shared_leaves_nothing() =>
        AtEveryCall(async (t, call) =>
        {
            ShareLinkResult result = null!;
            var reached = await t.With(
                call,
                () => t._deletion.DeleteAsync(Me, Id, None),
                async () => result = await t._sharing.TurnOnAsync(Me, Id, None));
            if (reached)
            {
                Assert.Null(result.Token);
                t.AssertNothingLeft();
            }

            return reached;
        });

    [Fact]
    public Task Sharing_a_recipe_while_all_data_is_deleted_leaves_nothing() =>
        AtEveryCall(async (t, call) =>
        {
            await t.TurnOn();
            var reached = await t.With(
                call,
                () => t._sharing.TurnOnAsync(Me, Id, None),
                () => t._userData.DeleteAsync(Me, UserDataParts.Recipes, None));
            t.AssertNothingLeft();
            return reached;
        });

    /// <summary>Between the first clean-up and the recipes, where no call of the share store lies.</summary>
    [Fact]
    public async Task A_link_made_just_before_all_recipes_are_deleted_leaves_nothing()
    {
        var token = string.Empty;
        var recipes = new EraserThatFirst(async () => token = await TurnOn(), _recipes);

        await new UserDataService(recipes, new InMemoryIdempotencyStore(), new InMemoryUserDocumentStore(), _sharing)
            .DeleteAsync(Me, UserDataParts.Recipes, None);

        Assert.False(await Works(token));
        AssertNothingLeft();
    }

    private sealed class EraserThatFirst(Func<Task> acts, IRecipeEraser recipes) : IRecipeEraser
    {
        public async Task<int> DeleteAllRecipesAsync(string userId, CancellationToken cancellationToken)
        {
            await acts();
            return await recipes.DeleteAllRecipesAsync(userId, cancellationToken);
        }
    }

    /// <summary>Text saved after the link was turned off must not reach a reader who was already under way.</summary>
    [Fact]
    public Task Turning_off_while_a_link_is_being_read_shows_nothing() =>
        AtEveryCall(async (t, call) =>
        {
            var token = await t.TurnOn();
            SharedRecipe? seen = null;
            var reached = await t.With(
                call,
                async () =>
                {
                    await t._sharing.TurnOffAsync(Me, Id, None);
                    t._recipes.Add(t._recipes.All.Single() with { Description = "Private now." });
                },
                async () => seen = await t._reader.ReadAsync(token, None));
            Assert.Equal(reached, seen is null);
            return reached;
        });

    [Fact]
    public async Task Turning_off_says_try_again_rather_than_off_when_others_keep_turning_it_on()
    {
        await TurnOn();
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

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => _sharing.TurnOffAsync(Me, Id, None));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
    }
}
