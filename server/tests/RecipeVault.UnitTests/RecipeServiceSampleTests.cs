using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Samples;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Every account starts with copies of the sample recipes, once; the originals never change, and
/// the user can restore the missing samples or reset all of them.
/// </summary>
public sealed class RecipeServiceSampleTests
{
    private const string Now = "2026-01-02T03:04:05.000Z";

    private readonly InMemoryRecipeRepository _repository = new();
    private readonly SampleRecipeCatalog _catalog = new();
    private readonly RecipeService _service;

    public RecipeServiceSampleTests() =>
        _service = new RecipeService(_repository, _catalog, new FakeTimeProvider(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero)));

    private string[] SampleIds => _catalog.ForUser("x").Select(r => r.Id).Order().ToArray();

    private async Task<IReadOnlyList<Recipe>> List(string userId) =>
        (await _service.ListAsync(userId, RecipeQuery.None, CancellationToken.None)).Recipes();

    [Fact]
    public void The_catalog_hands_out_copies_owned_by_the_user_and_the_originals_do_not_change()
    {
        var alice = _catalog.ForUser("alice");
        var bob = _catalog.ForUser("bob");

        Assert.Equal(7, alice.Count);
        Assert.All(alice, r => Assert.StartsWith("seed-", r.Id));
        Assert.All(alice, r => Assert.Equal("alice", r.UserId));
        Assert.All(bob, r => Assert.Equal("bob", r.UserId));
        Assert.Equal(alice.Select(r => r.Id), bob.Select(r => r.Id));
        Assert.Equal(alice.Select(r => r.Title), _catalog.ForUser("carol").Select(r => r.Title));
    }

    [Fact]
    public async Task The_first_list_adds_the_samples_dated_now()
    {
        var recipes = await List("u");

        Assert.Equal(SampleIds, recipes.Select(r => r.Id).Order());
        Assert.All(recipes, r => Assert.Equal(("u", Now, Now), (r.UserId, r.CreatedAt, r.UpdatedAt)));
        Assert.True(_repository.HasSamplesMarker("u"));
    }

    [Fact]
    public async Task A_second_list_does_not_add_them_again()
    {
        await List("u");
        await _service.UpdateAsync("u", "seed-shakshuka", new RecipeInput(Title: "My shakshuka"), CancellationToken.None);

        var recipes = await List("u");

        Assert.Equal(7, recipes.Count);
        Assert.Equal("My shakshuka", recipes.Single(r => r.Id == "seed-shakshuka").Title);
    }

    [Fact]
    public async Task Deleting_every_sample_does_not_bring_them_back_on_the_next_list()
    {
        foreach (var recipe in await List("u"))
        {
            Assert.True(await _service.DeleteAsync("u", recipe.Id, CancellationToken.None));
        }

        Assert.Empty(await List("u"));
    }

    [Fact]
    public async Task Concurrent_first_lists_add_the_samples_once()
    {
        var lists = await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => Task.Run(() => List("u"))));

        Assert.All(lists, list => Assert.Equal(SampleIds, list.Select(r => r.Id).Order()));
        Assert.Equal(7, _repository.All.Count);
        Assert.Equal(20, _repository.SeedSamplesCount);
    }

    [Fact]
    public async Task Seeding_never_overwrites_a_recipe_the_user_already_has_under_a_sample_id()
    {
        _repository.Add(InMemoryRecipeRepository.Sample("u", "seed-shakshuka", "Already mine"));

        var recipes = await List("u");

        Assert.Equal(7, recipes.Count);
        Assert.Equal("Already mine", recipes.Single(r => r.Id == "seed-shakshuka").Title);
    }

    [Fact]
    public async Task Restore_missing_re_adds_only_deleted_samples_and_keeps_edited_ones()
    {
        await List("u");
        await _service.DeleteAsync("u", "seed-cookies", CancellationToken.None);
        await _service.UpdateAsync("u", "seed-shakshuka", new RecipeInput(Title: "My shakshuka"), CancellationToken.None);

        var restored = await _service.RestoreSamplesAsync("u", SampleRestoreMode.Missing, CancellationToken.None);

        Assert.Equal(["seed-cookies"], restored.Value!.Select(r => r.Id));
        var recipes = await List("u");
        Assert.Equal(SampleIds, recipes.Select(r => r.Id).Order());
        Assert.Equal("My shakshuka", recipes.Single(r => r.Id == "seed-shakshuka").Title);
    }

    [Fact]
    public async Task Restore_reset_puts_every_sample_back_to_its_original()
    {
        var original = (await List("u")).Single(r => r.Id == "seed-shakshuka");
        await _service.UpdateAsync("u", "seed-shakshuka", new RecipeInput(Title: "My shakshuka"), CancellationToken.None);
        await _service.DeleteAsync("u", "seed-cookies", CancellationToken.None);

        var restored = await _service.RestoreSamplesAsync("u", SampleRestoreMode.Reset, CancellationToken.None);

        Assert.Equal(SampleIds, restored.Value!.Select(r => r.Id).Order());
        var recipes = await List("u");
        Assert.Equal(original, recipes.Single(r => r.Id == "seed-shakshuka"));
        Assert.Equal(SampleIds, recipes.Select(r => r.Id).Order());
    }

    [Theory]
    [InlineData(SampleRestoreMode.Missing)]
    [InlineData(SampleRestoreMode.Reset)]
    public async Task Restore_never_touches_the_users_own_recipes_or_another_user(SampleRestoreMode mode)
    {
        await List("u");
        await List("other");
        var mine = (await _service.CreateAsync("u", new RecipeInput(Title: "Mine"), CancellationToken.None)).Value!;
        await _service.UpdateAsync("other", "seed-shakshuka", new RecipeInput(Title: "Theirs"), CancellationToken.None);
        await _service.DeleteAsync("other", "seed-cookies", CancellationToken.None);

        await _service.RestoreSamplesAsync("u", mode, CancellationToken.None);

        Assert.Equal(mine, (await _service.GetVersionedAsync("u", mine.Id, CancellationToken.None))?.Recipe);
        var theirs = await List("other");
        Assert.Equal(6, theirs.Count);
        Assert.Equal("Theirs", theirs.Single(r => r.Id == "seed-shakshuka").Title);
    }

    [Fact]
    public async Task A_restore_before_any_list_records_the_marker_so_the_samples_are_not_added_twice()
    {
        await _service.RestoreSamplesAsync("u", SampleRestoreMode.Missing, CancellationToken.None);

        Assert.True(_repository.HasSamplesMarker("u"));
        Assert.Equal(7, (await List("u")).Count);
    }

    [Fact]
    public async Task Another_user_gets_their_own_samples_unaffected_by_the_first_users_edits()
    {
        await List("u");
        await _service.UpdateAsync("u", "seed-shakshuka", new RecipeInput(Title: "My shakshuka"), CancellationToken.None);

        var other = await List("other");

        Assert.Equal(_catalog.ForUser("x").Single(r => r.Id == "seed-shakshuka").Title, other.Single(r => r.Id == "seed-shakshuka").Title);
        Assert.All(other, r => Assert.Equal("other", r.UserId));
    }
}
