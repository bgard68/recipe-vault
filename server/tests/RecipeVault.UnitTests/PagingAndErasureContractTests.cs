using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;

namespace RecipeVault.UnitTests;

/// <summary>The in-memory fakes, paged by offset, against <see cref="PagingAndErasureContract"/>.</summary>
public sealed class InMemoryPagingAndErasureContractTests : PagingAndErasureContract
{
    private readonly InMemoryRecipeRepository _recipes = new();
    private readonly InMemoryIdempotencyStore _keys = new();

    public InMemoryPagingAndErasureContractTests()
    {
        Pages = new OffsetRecipePages(_recipes);
    }

    protected override IRecipeRepository Store => _recipes;

    protected override IRecipePageReader Pages { get; }

    protected override IRecipeEraser RecipeEraser => _recipes;

    protected override IIdempotencyStore KeyStore => _keys;

    protected override IIdempotencyEraser KeyEraser => _keys;
}

/// <summary>The local-file stores, in a temporary folder, against <see cref="PagingAndErasureContract"/>.</summary>
public sealed class LocalFilePagingAndErasureContractTests : PagingAndErasureContract, IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-paging-contract-" + Guid.NewGuid().ToString("N"));
    private readonly LocalFileRecipeRepository _recipes;
    private readonly LocalFileIdempotencyStore _keys;

    public LocalFilePagingAndErasureContractTests()
    {
        var file = Path.Combine(_directory, "recipes.json");
        _recipes = new LocalFileRecipeRepository(file);
        _keys = new LocalFileIdempotencyStore(file, TimeProvider.System);
        Pages = new OffsetRecipePages(_recipes);
    }

    protected override IRecipeRepository Store => _recipes;

    protected override IRecipePageReader Pages { get; }

    protected override IRecipeEraser RecipeEraser => _recipes;

    protected override IIdempotencyStore KeyStore => _keys;

    protected override IIdempotencyEraser KeyEraser => _keys;

    public void Dispose()
    {
        _recipes.Dispose();
        _keys.Dispose();
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }
}
