using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>Sharing end to end over the in-memory stores: which links work, what they show and what is stored.</summary>
public sealed class RecipeSharingServiceTests : SharingTestBase
{
    [Fact]
    public async Task A_link_opens_the_recipe_until_it_is_turned_off()
    {
        Assert.False(await _sharing.IsSharedAsync(Me, Id, None));
        var token = await TurnOn();

        Assert.True(await _sharing.IsSharedAsync(Me, Id, None));
        Assert.Equal("Toast", (await _reader.ReadAsync(token, None))!.Title);

        await _sharing.TurnOffAsync(Me, Id, None);
        Assert.False(await _sharing.IsSharedAsync(Me, Id, None));
        Assert.False(await Works(token));
        AssertNothingLeft();
        await _sharing.TurnOffAsync(Me, Id, None);
    }

    [Fact]
    public async Task Turning_on_again_replaces_the_link()
    {
        var old = await TurnOn();
        var current = await TurnOn();

        Assert.NotEqual(old, current);
        Assert.False(await Works(old));
        Assert.True(await Works(current));
        Assert.Single(_shares.Lookups);
    }

    [Fact]
    public async Task A_record_that_was_saved_although_its_answer_was_lost_is_recognised()
    {
        var old = await TurnOn();
        _shares.LoseNextSaveAnswer = true;

        var current = await TurnOn();

        Assert.False(_shares.LoseNextSaveAnswer);
        Assert.True(await Works(current));
        Assert.False(await Works(old));
        Assert.False(Assert.Single(_shares.Lookups).Pending);
    }

    [Fact]
    public async Task Another_users_recipe_cannot_be_shared_seen_or_turned_off()
    {
        var token = await TurnOn();

        Assert.Equal(ShareLinkStatus.NotFound, (await _sharing.TurnOnAsync("someone-else", Id, None)).Status);
        Assert.False(await _sharing.IsSharedAsync("someone-else", Id, None));
        await _sharing.TurnOffAsync("someone-else", Id, None);
        await _sharing.TurnOffAllAsync("someone-else", None);

        Assert.True(await Works(token));
    }

    [Fact]
    public async Task Only_a_hash_is_stored_and_printing_the_result_does_not_show_the_token()
    {
        var result = await _sharing.TurnOnAsync(Me, Id, None);
        var stored = string.Join('\n', _shares.Shares) + string.Join('\n', _shares.Lookups);

        Assert.DoesNotContain(result.Token!, stored, StringComparison.Ordinal);
        Assert.Contains(ShareToken.Hash(result.Token!), stored, StringComparison.Ordinal);
        Assert.DoesNotContain(result.Token!, result.ToString()!, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA+")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\u00e9")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\uff21")]
    public async Task A_malformed_token_is_refused_before_any_read(string? token)
    {
        await TurnOn();
        _shares.ResetCalls();

        Assert.Null(await _reader.ReadAsync(token, None));
        Assert.Equal(0, _shares.Calls);
    }

    [Fact]
    public async Task An_unknown_token_costs_one_read_and_a_working_one_four()
    {
        var token = await TurnOn();
        _shares.ResetCalls();
        Assert.False(await Works(ShareToken.New()));
        Assert.Equal(1, _shares.Calls);

        // Three share reads, and one of the recipe between the last two.
        _shares.ResetCalls();
        Assert.True(await Works(token));
        Assert.Equal(3, _shares.Calls);
    }

    [Fact]
    public void Tokens_are_43_base64url_characters_and_never_repeat()
    {
        var tokens = Enumerable.Range(0, 1000).Select(_ => ShareToken.New()).ToList();

        Assert.All(tokens, t => Assert.True(ShareToken.IsWellFormed(t)));
        Assert.Equal(tokens.Count, tokens.Distinct(StringComparer.Ordinal).Count());
    }

    [Fact]
    public async Task A_lookup_alone_opens_nothing()
    {
        var token = ShareToken.New();
        await _shares.AddPendingLookupAsync(new ShareLookup(ShareToken.Hash(token), Me, Id), None);
        Assert.False(await Works(token));

        await TurnOn();
        Assert.False(await Works(token));
    }

    [Fact]
    public async Task Deleting_and_restoring_a_shared_sample_does_not_bring_the_link_back()
    {
        _samples.Originals = [InMemoryRecipeRepository.Sample("template", "seed-1", "Sample")];
        await _service.ListAsync(Me, RecipeQuery.None, None);
        var token = await TurnOn("seed-1");

        // The clean-up fails, so the share records outlive the recipe.
        Assert.True(await FailsAt(1, false, () => _deletion.DeleteAsync(Me, "seed-1", None)));
        Assert.Single(_shares.Shares);
        Assert.False(await Works(token));

        _clock.Advance(TimeSpan.FromSeconds(1));
        await _service.RestoreSamplesAsync(Me, SampleRestoreMode.Missing, None);

        Assert.NotNull(await _recipes.GetForUpdateAsync(Me, "seed-1", None));
        Assert.False(await Works(token));
        Assert.False(await _sharing.IsSharedAsync(Me, "seed-1", None));

        var replacement = await TurnOn("seed-1");
        Assert.True(await Works(replacement));
        Assert.False(await Works(token));
        Assert.Single(_shares.Lookups);
    }

    [Fact]
    public async Task Resetting_the_samples_removes_the_sharing_of_the_samples_and_of_nothing_else()
    {
        await AddSamples();
        _recipes.Add(InMemoryRecipeRepository.Sample("someone-else", "seed-1"));
        string[] samples = [await TurnOn("seed-1"), await TurnOn("seed-2")];
        var mine = await TurnOn();
        var theirs = (await _sharing.TurnOnAsync("someone-else", "seed-1", None)).Token!;

        Assert.Equal(RecipeResultStatus.Ok, (await Reset()).Status);

        Assert.False(await Works(samples[0]));
        Assert.False(await Works(samples[1]));
        Assert.True(await Works(mine));
        Assert.True(await Works(theirs));
        Assert.Equal(2, _shares.Shares.Count);
        Assert.Equal(2, _shares.Lookups.Count);
    }

    [Fact]
    public async Task A_refused_reset_leaves_the_sharing_as_it_was()
    {
        await AddSamples();
        var token = await TurnOn("seed-1");
        await _service.DeleteAsync(Me, "seed-2", None);
        for (var i = _recipes.All.Count; i < RecipeService.MaxRecipesPerUser; i++)
        {
            _recipes.Add(InMemoryRecipeRepository.Sample(Me, $"more-{i}"));
        }

        _shares.ResetCalls();
        Assert.Equal(RecipeResultStatus.LimitReached, (await Reset()).Status);

        Assert.Equal(0, _shares.Calls);
        Assert.True(await Works(token));
    }

    [Fact]
    public async Task Restoring_missing_samples_does_not_touch_the_sharing()
    {
        await AddSamples();
        var token = await TurnOn("seed-1");
        await _service.DeleteAsync(Me, "seed-2", None);
        _shares.ResetCalls();

        var restored = await _restore.RestoreAsync(Me, SampleRestoreMode.Missing, None);

        Assert.Equal("seed-2", Assert.Single(restored.Value!).Id);
        Assert.Equal(0, _shares.Calls);
        Assert.True(await Works(token));
    }

    [Fact]
    public async Task A_reset_costs_one_share_read_when_no_sample_is_shared()
    {
        await AddSamples();
        await TurnOn();
        _shares.ResetCalls();

        await Reset();

        Assert.Equal(1, _shares.Calls);
    }

    [Fact]
    public async Task A_refused_conditional_delete_leaves_the_link_working()
    {
        var token = await TurnOn();

        var refused = await _deletion.DeleteIfMatchAsync(Me, Id, "\"old\"", None);
        Assert.Equal(RecipeResultStatus.PreconditionFailed, refused.Status);
        Assert.True(await Works(token));

        var deleted = await _deletion.DeleteIfMatchAsync(Me, Id, refused.Version!, None);
        Assert.Equal(RecipeResultStatus.Ok, deleted.Status);
        AssertNothingLeft();
    }

    /// <summary>
    /// The public type's fields, exactly. A field added to Recipe does not show up here; one added to
    /// SharedRecipe fails this test, and needs a thought for whether strangers may see it.
    /// </summary>
    [Fact]
    public void A_shared_recipe_has_only_the_listed_fields()
    {
        Assert.Equal(
            [
                "Category", "CookTime", "Description", "Difficulty", "ImageUrl", "Ingredients",
                "PrepTime", "Servings", "SourceUrl", "Steps", "Tags", "Title",
            ],
            typeof(SharedRecipe).GetProperties().Select(p => p.Name).Order(StringComparer.Ordinal));
        Assert.Equal(
            ["Amount", "Id", "Item", "Unit"],
            typeof(SharedIngredient).GetProperties().Select(p => p.Name).Order(StringComparer.Ordinal));
    }

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("data:text/html,x")]
    [InlineData("/relative")]
    public void A_stored_link_that_is_not_a_web_address_is_not_shown(string link)
    {
        var recipe = InMemoryRecipeRepository.Sample(Me, Id) with
        {
            ImageUrl = link,
            SourceUrl = "https://example.com/a",
            Ingredients = [new Ingredient("private-id", "1", "l", "milk")],
        };

        var shared = SharedRecipe.From(recipe);

        Assert.Null(shared.ImageUrl);
        Assert.Equal("https://example.com/a", shared.SourceUrl);
        Assert.Equal("1", Assert.Single(shared.Ingredients).Id);
    }
}
