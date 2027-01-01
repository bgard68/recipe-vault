using RecipeVault.Application.Freshness;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The public recipes that stay in memory for hours, so that visitors do not keep a hosted PostgreSQL awake.
/// <see cref="Two"/> processes stand for the old and the new version of the app during a deployment: each has
/// its own memory, and they share the store and the mark.
/// </summary>
public sealed class PublicRecipeUpkeepTests : PublishingTestBase
{
    private static readonly TimeSpan KeepFor = TimeSpan.FromHours(12);
    private readonly TestChangeMark _mark;

    public PublicRecipeUpkeepTests() => _mark = new TestChangeMark(_clock);

    private PublicRecipeCache Process() => new(_store, _owner, _clock, _linkStore, new PublicRecipeUpkeep(_mark, KeepFor));

    private (PublicRecipeCache Here, PublicRecipeCache There) Two => (Process(), Process());

    private int Reads => _store.CallsOf(InMemoryPublicationStore.List);

    private PublicationRemovalService RemovalIn(PublicRecipeCache cache) => new(_store, _recipes, cache, _linkStore);

    private static async Task<int> CountAsync(PublicRecipeCache cache) => (await cache.GetAsync(None)).Publications.Count;

    private void Pass(TimeSpan time) => _clock.Advance(time);

    [Fact]
    public async Task Without_a_change_visitors_cost_one_read_in_twelve_hours()
    {
        await PublishAsync();
        var (here, _) = Two;
        var before = Reads;

        for (var minutes = 0; minutes < 12 * 60; minutes += 5)
        {
            Assert.Equal(1, await CountAsync(here));
            Pass(TimeSpan.FromMinutes(5));
        }

        Assert.Equal(before + 1, Reads);
        Pass(TimeSpan.FromMinutes(10));
        Assert.Equal(1, await CountAsync(here));
        Assert.Equal(before + 2, Reads);
    }

    [Fact]
    public async Task A_recipe_taken_back_is_gone_at_once_here_and_within_ten_minutes_in_another_process()
    {
        await PublishAsync();
        var (here, there) = Two;
        await CountAsync(here);
        await CountAsync(there);
        Pass(TimeSpan.FromHours(3));
        await CountAsync(there);

        await RemovalIn(here).RemoveAsync(Me, Id, None);

        Assert.Equal(0, await CountAsync(here));
        Pass(PublicRecipeCache.Lifetime);
        Assert.Equal(0, await CountAsync(there));
    }

    /// <summary>The other process reads just after the mark was set and just before the change lands.</summary>
    [Fact]
    public async Task A_read_between_the_mark_and_the_change_is_not_kept_for_hours()
    {
        await PublishAsync();
        var (here, there) = Two;
        _store.Before = async call =>
        {
            if (call == InMemoryPublicationStore.Delete)
            {
                Assert.Equal(1, await CountAsync(there));
            }
        };

        await RemovalIn(here).RemoveAsync(Me, Id, None);
        Pass(PublicRecipeCache.Lifetime);

        Assert.Equal(0, await CountAsync(there));
    }

    [Fact]
    public async Task What_is_read_soon_after_a_change_is_read_once_more_and_then_kept()
    {
        await PublishAsync();
        var (here, _) = Two;
        _mark.Set(_clock.GetUtcNow());
        Pass(TimeSpan.FromMinutes(1));
        await CountAsync(here);
        var before = Reads;

        Pass(PublicRecipeCache.Lifetime);
        await CountAsync(here);
        Assert.Equal(before + 1, Reads);

        Pass(TimeSpan.FromHours(6));
        await CountAsync(here);
        Assert.Equal(before + 1, Reads);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_mark_that_cannot_be_read_or_lies_in_the_future_means_every_ten_minutes_as_before(bool unreadable)
    {
        await PublishAsync();
        var (here, _) = Two;
        _mark.Unreadable = unreadable;
        _mark.Set(_clock.GetUtcNow() + TimeSpan.FromDays(400));
        await CountAsync(here);
        var before = Reads;

        for (var i = 1; i <= 3; i++)
        {
            Pass(PublicRecipeCache.Lifetime);
            await CountAsync(here);
            Assert.Equal(before + i, Reads);
        }
    }

    [Fact]
    public void A_clock_that_was_set_back_makes_it_read_again()
    {
        var upkeep = new PublicRecipeUpkeep(_mark, KeepFor);
        var now = _clock.GetUtcNow();

        Assert.True(upkeep.MayKeep(now, now));
        Assert.False(upkeep.MayKeep(now + TimeSpan.FromSeconds(1), now));
        Assert.False(upkeep.MayKeep(now - KeepFor, now));
    }

    [Fact]
    public async Task A_change_that_fails_sets_the_mark_all_the_same()
    {
        await PublishAsync();
        var (here, _) = Two;
        _store.Before = FailOn(InMemoryPublicationStore.Delete);

        await Assert.ThrowsAsync<RecipeStoreException>(() => RemovalIn(here).RemoveAsync(Me, Id, None));

        Assert.Equal(_clock.GetUtcNow(), _mark.Last());
    }

    [Fact]
    public async Task Many_visitors_at_the_same_moment_share_the_decision()
    {
        await PublishAsync();
        var (here, _) = Two;
        await CountAsync(here);
        var before = Reads;
        Pass(TimeSpan.FromHours(1));

        var counts = await Task.WhenAll(Enumerable.Range(0, 50).Select(_ => Task.Run(() => CountAsync(here))));

        Assert.All(counts, count => Assert.Equal(1, count));
        Assert.Equal(before, Reads);
    }

    [Fact]
    public void The_mark_in_memory_counts_the_start_as_a_change()
    {
        var start = _clock.GetUtcNow();
        var mark = new ProcessChangeMark(_clock);
        Assert.Equal(start, mark.Last());

        Pass(TimeSpan.FromMinutes(3));
        mark.Set();
        Assert.Equal(start + TimeSpan.FromMinutes(3), mark.Last());
    }
}
