using System.Collections.Concurrent;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Tests;

/// <summary>
/// A recipe store in memory, for tests. Shared by the unit and API suites (linked into the API
/// test project). <see cref="FailWith"/> makes every call throw, to exercise the 500 path.
/// </summary>
public sealed class InMemoryRecipeRepository(string backend = StorageBackends.LocalFile) : IRecipeRepository
{
    private readonly ConcurrentDictionary<(string UserId, string Id), Recipe> _recipes = new();

    public string Backend { get; } = backend;

    public Exception? FailWith { get; set; }

    public int UpsertCount { get; private set; }

    public IReadOnlyList<Recipe> All => _recipes.Values.ToList();

    public void Add(Recipe recipe) => _recipes[(recipe.UserId, recipe.Id)] = recipe;

    public Task<IReadOnlyList<Recipe>> ListByUserAsync(string userId, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        IReadOnlyList<Recipe> list = _recipes.Values
            .Where(r => r.UserId == userId)
            .OrderByDescending(r => r.UpdatedAt, StringComparer.Ordinal)
            .ToList();
        return Task.FromResult(list);
    }

    public Task<Recipe?> GetByIdAsync(string userId, string id, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        return Task.FromResult(_recipes.GetValueOrDefault((userId, id)));
    }

    public Task<Recipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        UpsertCount++;
        _recipes[(recipe.UserId, recipe.Id)] = recipe;
        return Task.FromResult(recipe);
    }

    public Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        return Task.FromResult(_recipes.TryRemove((userId, id), out _));
    }

    private void ThrowIfFailing()
    {
        if (FailWith is not null)
        {
            throw FailWith;
        }
    }

    public static Recipe Sample(string userId, string id, string title = "Toast", string updatedAt = "2025-01-01T00:00:00.000Z") =>
        new(
            Id: id,
            UserId: userId,
            Title: title,
            Description: "Bread, heated.",
            Category: "Breakfast",
            Difficulty: "Easy",
            PrepTime: 1,
            CookTime: 3,
            Servings: 1,
            Rating: 4,
            Favorite: false,
            Tags: ["quick"],
            Ingredients: [new Ingredient("i-1", "2", "slices", "bread")],
            Steps: ["Toast it."],
            Notes: string.Empty,
            ImageUrl: null,
            SourceUrl: null,
            CreatedAt: "2025-01-01T00:00:00.000Z",
            UpdatedAt: updatedAt);
}
