using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Imports are saved atomically, and updates neither lose a concurrent change nor resurrect a
/// recipe deleted meanwhile. <see cref="InMemoryRecipeRepository.BeforeReplace"/> plays the other
/// request, between the update's read and its replace.
/// </summary>
public sealed class RecipeServiceConcurrencyTests
{
    private readonly InMemoryRecipeRepository _repository = new();
    private readonly RecipeService _service;

    public RecipeServiceConcurrencyTests() =>
        _service = new RecipeService(_repository, new TestSampleRecipes(), new FakeTimeProvider(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero)));

    private static List<RecipeInput?> Inputs(int count) =>
        Enumerable.Range(1, count).Select(i => (RecipeInput?)new RecipeInput(Title: $"R{i}")).ToList();

    [Fact]
    public async Task Import_saves_every_recipe_in_one_atomic_call()
    {
        var result = await _service.ImportAsync("u", Inputs(3), CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        Assert.Equal(1, _repository.AddRangeCount);
        Assert.Equal(0, _repository.UpsertCount);
        Assert.Equal(["R1", "R2", "R3"], _repository.All.Select(r => r.Title).Order());
    }

    [Fact]
    public async Task A_store_failure_part_way_through_an_import_saves_nothing_and_propagates()
    {
        _repository.FailAddRangeAt = 1;

        var error = await Assert.ThrowsAsync<IOException>(() => _service.ImportAsync("u", Inputs(3), CancellationToken.None));

        Assert.Same(_repository.AddRangeFailure, error);
        Assert.Empty(_repository.All);
    }

    [Fact]
    public async Task An_import_with_nothing_to_save_does_not_call_the_store()
    {
        var result = await _service.ImportAsync("u", [null, new RecipeInput(Title: " ")], CancellationToken.None);

        Assert.Empty(result.Value!);
        Assert.Equal(0, _repository.AddRangeCount);
    }

    [Fact]
    public async Task An_update_that_races_another_change_is_retried_and_both_changes_survive()
    {
        _repository.Add(InMemoryRecipeRepository.Sample("u", "r-1"));
        _repository.BeforeReplace = _ =>
        {
            _repository.BeforeReplace = null; // one concurrent change only
            var stored = _repository.All.Single();
            _repository.Add(stored with { Favorite = true, UpdatedAt = "2025-06-01T00:00:00.000Z" });
        };

        var result = await _service.UpdateAsync("u", "r-1", new RecipeInput(Title: "Renamed"), CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        var saved = _repository.All.Single();
        Assert.Equal("Renamed", saved.Title);
        Assert.True(saved.Favorite);
        Assert.Equal(saved, result.Value);
        Assert.Equal(2, _repository.ReplaceCount);
    }

    [Fact]
    public async Task An_update_that_keeps_conflicting_gives_up_after_three_attempts()
    {
        _repository.Add(InMemoryRecipeRepository.Sample("u", "r-1"));
        _repository.BeforeReplace = _ =>
            _repository.Add(_repository.All.Single() with { Notes = Guid.NewGuid().ToString() });

        var result = await _service.UpdateAsync("u", "r-1", new RecipeInput(Title: "Renamed"), CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Conflict, result.Status);
        Assert.Equal("This recipe was changed at the same time by another request. Reload and try again.", result.Error);
        Assert.Equal(RecipeService.MaxUpdateAttempts, _repository.ReplaceCount);
        Assert.Equal("Toast", _repository.All.Single().Title);
    }

    [Fact]
    public async Task An_update_racing_a_delete_is_not_found_and_the_recipe_stays_deleted()
    {
        _repository.Add(InMemoryRecipeRepository.Sample("u", "r-1"));
        _repository.BeforeReplace = _ => _repository.Remove("u", "r-1");

        var result = await _service.UpdateAsync("u", "r-1", new RecipeInput(Title: "Renamed"), CancellationToken.None);

        Assert.Equal(RecipeResultStatus.NotFound, result.Status);
        Assert.Empty(_repository.All);
    }
}
