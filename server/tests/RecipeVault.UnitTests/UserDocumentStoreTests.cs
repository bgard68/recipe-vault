using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>The in-memory fake against <see cref="UserDocumentStoreContract"/>.</summary>
public sealed class InMemoryUserDocumentStoreContractTests : UserDocumentStoreContract
{
    private readonly InMemoryUserDocumentStore _store = new();

    protected override IUserDocumentStore Store => _store;
}

/// <summary>The local-file store, in a temporary folder, against <see cref="UserDocumentStoreContract"/>, and its file.</summary>
public sealed class LocalFileUserDocumentStoreTests : UserDocumentStoreContract, IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-documents-" + Guid.NewGuid().ToString("N"));
    private readonly LocalFileUserDocumentStore _store;

    public LocalFileUserDocumentStoreTests()
    {
        _store = new LocalFileUserDocumentStore(RecipeFile);
    }

    private string RecipeFile => Path.Combine(_directory, "recipes.json");

    protected override IUserDocumentStore Store => _store;

    public void Dispose()
    {
        _store.Dispose();
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    [Fact]
    public async Task Documents_are_in_a_sidecar_and_survive_a_restart_with_their_version()
    {
        var version = await _store.TryCreateAsync("u", Plan, PlanOf("kept"), None);

        using var restarted = new LocalFileUserDocumentStore(RecipeFile);
        var read = await restarted.GetAsync<MealPlan>("u", Plan, None);

        Assert.Equal(version, read!.Version);
        Assert.Equal("kept", read.Document.Entries.Single().Title);
        Assert.True(File.Exists(RecipeFile + ".documents.json"));
        Assert.False(File.Exists(RecipeFile));
    }

    [Fact]
    public async Task A_corrupt_file_is_an_error_and_is_left_as_it_is()
    {
        Directory.CreateDirectory(_directory);
        await File.WriteAllTextAsync(_store.FilePath, "[{\"userId\":");

        await Assert.ThrowsAsync<JsonException>(() => _store.GetAsync<MealPlan>("u", Plan, None));
        await Assert.ThrowsAsync<JsonException>(() => _store.TryCreateAsync("u", Plan, PlanOf("x"), None));

        Assert.Equal("[{\"userId\":", await File.ReadAllTextAsync(_store.FilePath));
    }
}

/// <summary>What can be shown about the Cosmos DB side without an emulator: the choice of store and the reserved ids.</summary>
public sealed class CosmosUserDocumentTests
{
    private static ServiceProvider Services() => new ServiceCollection()
        .AddSingleton<IConfiguration>(new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Cosmos:Endpoint"] = "https://localhost:8081" })
            .Build())
        .AddSingleton(TimeProvider.System)
        .AddInfrastructure(Path.Combine(Path.GetTempPath(), "rv-unused-" + Guid.NewGuid().ToString("N"), "recipes.json"))
        .BuildServiceProvider();

    [Fact]
    public void The_app_registers_the_Cosmos_store()
    {
        using var services = Services();

        Assert.IsType<CosmosUserDocumentStore>(services.GetRequiredService<IUserDocumentStore>());
    }

    /// <summary>The repository has no container here, so an id it did not refuse outright would throw.</summary>
    [Theory]
    [InlineData("userdoc-meal-plan")]
    [InlineData("userdoc-shopping-list")]
    public async Task The_recipe_repository_refuses_the_documents_ids_before_it_asks_the_store(string id)
    {
        var repository = new CosmosRecipeRepository(null!, TimeProvider.System);
        var recipe = InMemoryRecipeRepository.Sample("u", id, "Overwrite");

        Assert.Null(await repository.GetForUpdateAsync("u", id, CancellationToken.None));
        Assert.Equal(ReplaceStatus.NotFound, (await repository.ReplaceAsync(recipe, "\"any\"", CancellationToken.None)).Status);
        Assert.False(await repository.DeleteAsync("u", id, CancellationToken.None));
        Assert.Equal(DeleteStatus.NotFound, await repository.DeleteIfMatchAsync("u", id, "\"any\"", CancellationToken.None));
        await Assert.ThrowsAsync<ArgumentException>(() => repository.UpsertAsync(recipe, CancellationToken.None));
    }
}
