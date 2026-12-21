using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;

namespace RecipeVault.UnitTests;

/// <summary>
/// The in-memory fake against <see cref="RecipeRepositoryContract"/>: every service and API test
/// stands on it, so it has to behave like the real stores it stands in for.
/// </summary>
public sealed class InMemoryRecipeRepositoryContractTests : RecipeRepositoryContract
{
    protected override IRecipeRepository Store { get; } = new InMemoryRecipeRepository();
}

/// <summary>The local-file store against <see cref="RecipeRepositoryContract"/>, in a temporary folder.</summary>
public sealed class LocalFileRecipeRepositoryContractTests : RecipeRepositoryContract, IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-contract-" + Guid.NewGuid().ToString("N"));
    private readonly LocalFileRecipeRepository _store;

    public LocalFileRecipeRepositoryContractTests()
    {
        _store = new LocalFileRecipeRepository(Path.Combine(_directory, "recipes.json"));
    }

    protected override IRecipeRepository Store => _store;

    public void Dispose()
    {
        _store.Dispose();
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }
}
