using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>New accounts get the owner's version of a starter under the starter's id: one recipe, never two.</summary>
public sealed class LinkedStarterTests : PublishingTestBase
{
    private const string New = "new-user";
    private const string Starter = "seed-2";

    private readonly RecipeService _accounts;

    public LinkedStarterTests()
    {
        _samples.Originals =
        [
            InMemoryRecipeRepository.Sample("template", "seed-1", "Sample 1"),
            InMemoryRecipeRepository.Sample("template", Starter, "Sample 2"),
            InMemoryRecipeRepository.Sample("template", "seed-3", "Sample 3"),
        ];
        _accounts = new RecipeService(_recipes, _samples, _clock, _publicSamples);
    }

    private async Task<IReadOnlyList<Recipe>> StampedAsync(string userId = New) =>
        await _samples.StampedWithPublicAsync(_publicSamples, userId, _clock, None);

    private async Task<IReadOnlyList<(string Id, string Title)>> SeededAsync(string userId = New) =>
        (await _accounts.ListAsync(userId, RecipeQuery.None, None)).Recipes()
            .Select(r => (r.Id, r.Title)).OrderBy(r => r.Id, StringComparer.Ordinal).ToList();

    private async Task GiveAsync(string builtInId = Starter)
    {
        await LinkAsync(builtInId);
        await PublishAsync(choices: Choices(forNewAccounts: true));
    }

    [Fact]
    public async Task The_owner_s_version_takes_the_starter_s_id_and_place()
    {
        await GiveAsync();

        var stamped = await StampedAsync();

        Assert.Equal([("seed-1", "Sample 1"), (Starter, "Toast"), ("seed-3", "Sample 3")], stamped.Select(r => (r.Id, r.Title)));
        Assert.All(stamped, r => Assert.Equal((New, "2026-01-02T03:04:05.000Z"), (r.UserId, r.CreatedAt)));
        Assert.Equal([("seed-1", "Sample 1"), (Starter, "Toast"), ("seed-3", "Sample 3")], await SeededAsync());
    }

    [Theory]
    [InlineData(SampleRestoreMode.Missing, "Sample 2")]
    [InlineData(SampleRestoreMode.Reset, "Toast")]
    public async Task An_account_that_has_the_starter_changes_only_when_it_is_reset(SampleRestoreMode mode, string expected)
    {
        await SeededAsync();
        await GiveAsync();
        Assert.Contains((Starter, "Sample 2"), await SeededAsync());

        await _accounts.RestoreSamplesAsync(New, mode, None);

        Assert.Equal([("seed-1", "Sample 1"), (Starter, expected), ("seed-3", "Sample 3")], await SeededAsync());
    }

    [Fact]
    public async Task Adding_back_a_missing_starter_gives_the_owner_s_version()
    {
        await SeededAsync();
        await GiveAsync();
        await _recipes.DeleteAsync(New, Starter, None);

        await _accounts.RestoreSamplesAsync(New, SampleRestoreMode.Missing, None);

        Assert.Equal([("seed-1", "Sample 1"), (Starter, "Toast"), ("seed-3", "Sample 3")], await SeededAsync());
    }

    [Fact]
    public async Task Turned_off_in_the_demo_new_accounts_still_get_it()
    {
        await GiveAsync();
        await TurnOffAsync(Starter);

        Assert.Contains((Starter, "Toast"), await SeededAsync());
    }

    /// <summary>A starter turned off without a copy for new accounts stays what it is for them.</summary>
    [Fact]
    public async Task Turned_off_without_a_copy_for_them_new_accounts_get_the_plain_starter()
    {
        await LinkAsync(Starter);
        await PublishAsync();
        await TurnOffAsync(Starter);

        Assert.Equal([("seed-1", "Sample 1"), (Starter, "Sample 2"), ("seed-3", "Sample 3")], await SeededAsync());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("seed-chili")]
    public async Task One_that_stands_for_no_starter_keeps_its_public_id(string? builtInId)
    {
        if (builtInId is not null)
        {
            await LinkAsync(builtInId);
        }

        var publicId = (await PublishAsync(choices: Choices(forNewAccounts: true))).Publication.PublicId;

        var stamped = await StampedAsync();

        Assert.Equal(["seed-1", Starter, "seed-3", publicId], stamped.Select(r => r.Id));
        Assert.StartsWith(PublicRecipe.IdPrefix, publicId, StringComparison.Ordinal);
    }

    [Fact]
    public async Task The_owner_gets_the_plain_starters()
    {
        await GiveAsync();

        Assert.Equal(["Sample 1", "Sample 2", "Sample 3"], (await StampedAsync(Me)).Select(r => r.Title));
    }

    [Theory]
    [InlineData("")]
    [InlineData("user-2")]
    public async Task Without_this_owner_in_the_setting_new_accounts_get_the_plain_starters(string setting)
    {
        await GiveAsync();
        _configured = setting;

        Assert.Equal(["Sample 1", "Sample 2", "Sample 3"], (await StampedAsync()).Select(r => r.Title));
    }

    [Fact]
    public async Task While_the_links_cannot_be_read_nothing_is_seeded_and_the_next_list_makes_up_for_it()
    {
        await GiveAsync();
        _linkStore.Before = FailOn(InMemoryBuiltInLinkStore.Get);

        await Assert.ThrowsAsync<RecipeStoreException>(() => SeededAsync());

        Assert.False(_recipes.HasSamplesMarker(New));
        Assert.DoesNotContain(_recipes.All, r => r.UserId == New);
        _linkStore.Before = null;
        _clock.Advance(PublicRecipeCache.RetryDelay);
        Assert.Equal([("seed-1", "Sample 1"), (Starter, "Toast"), ("seed-3", "Sample 3")], await SeededAsync());
    }
}
