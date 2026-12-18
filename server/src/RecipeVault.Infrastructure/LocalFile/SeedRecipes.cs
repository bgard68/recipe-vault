using System.Text.Json;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>The sample recipes a fresh local store starts with (embedded seed-recipes.json).</summary>
internal static class SeedRecipes
{
    private const string ResourceName = "RecipeVault.Infrastructure.LocalFile.seed-recipes.json";

    public static List<Recipe> ForUser(string userId)
    {
        using var stream = typeof(SeedRecipes).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException($"Embedded resource {ResourceName} is missing from the build.");
        var recipes = JsonSerializer.Deserialize<List<Recipe>>(stream, RecipeJson.Options)
            ?? throw new InvalidOperationException($"Embedded resource {ResourceName} is empty.");
        return recipes.Select(r => r with { UserId = userId }).ToList();
    }
}
