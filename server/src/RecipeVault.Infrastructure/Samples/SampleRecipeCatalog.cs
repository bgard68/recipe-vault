using System.Text.Json;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure.Samples;

/// <summary>
/// The original sample recipes, shipped inside the assembly (embedded sample-recipes.json) so they
/// cannot be edited at run time. The resource is parsed once per process, on first use and
/// thread-safely; every call hands out new records stamped with the caller's user id. A record's
/// lists are exposed read-only and nothing in the app mutates them, so a copy (or a user's edit,
/// which builds a new record) cannot change the originals.
/// </summary>
public sealed class SampleRecipeCatalog : ISampleRecipeSource
{
    private const string ResourceName = "RecipeVault.Infrastructure.Samples.sample-recipes.json";

    private static readonly Lazy<IReadOnlyList<Recipe>> Originals = new(Load, LazyThreadSafetyMode.ExecutionAndPublication);

    public IReadOnlyList<Recipe> ForUser(string userId) =>
        Originals.Value.Select(r => r with { UserId = userId }).ToList();

    private static IReadOnlyList<Recipe> Load()
    {
        using var stream = typeof(SampleRecipeCatalog).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException($"Embedded resource {ResourceName} is missing from the build.");
        var recipes = JsonSerializer.Deserialize<List<Recipe>>(stream, RecipeJson.Options)
            ?? throw new InvalidOperationException($"Embedded resource {ResourceName} is empty.");
        return recipes.AsReadOnly();
    }
}
