using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Tests;

/// <summary>
/// A sample-recipe source for tests. Shared by the unit and API suites (linked into the API test
/// project). Empty by default, so tests about other behaviour see only the recipes they set up;
/// a test about samples sets <see cref="Originals"/> (or uses the real catalog).
/// </summary>
public sealed class TestSampleRecipes : ISampleRecipeSource
{
    public IReadOnlyList<Recipe> Originals { get; set; } = [];

    public IReadOnlyList<Recipe> ForUser(string userId) => Originals.Select(r => r with { UserId = userId }).ToList();
}
