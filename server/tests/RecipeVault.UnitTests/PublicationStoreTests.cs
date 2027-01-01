using System.Net;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>The in-memory fake against <see cref="PublicationStoreContract"/>.</summary>
public sealed class InMemoryPublicationStoreContractTests : PublicationStoreContract
{
    protected override IPublicationStore Store { get; } = new InMemoryPublicationStore();
}

/// <summary>The local-file store against <see cref="PublicationStoreContract"/>, and what is its own.</summary>
public sealed class LocalFilePublicationStoreTests : PublicationStoreContract, IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-public-" + Guid.NewGuid().ToString("N"));
    private readonly LocalFilePublicationStore _store;

    public LocalFilePublicationStoreTests() => _store = new LocalFilePublicationStore(RecipeFilePath);

    protected override IPublicationStore Store => _store;

    private string RecipeFilePath => Path.Combine(_directory, "recipes.json");

    public void Dispose()
    {
        _store.Dispose();
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    [Fact]
    public async Task Publications_survive_a_restart()
    {
        var saved = await SaveNewAsync(Make(NewOwner("pub-restart"), photo: Photo(1)), Photo(1));

        using var restarted = new LocalFilePublicationStore(RecipeFilePath);

        Assert.Equal(saved.Version, Assert.Single(await restarted.ListAsync(None)).Version);
        Assert.Equal(Photo(1).Hash, (await restarted.GetPhotoAsync(saved.Publication.OwnerId, "r-1", None))!.Hash);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("null")]
    [InlineData("[{\"ownerId\":")]
    public async Task A_file_that_cannot_be_read_is_an_error_and_stays_as_it_is(string content)
    {
        Directory.CreateDirectory(_directory);
        await File.WriteAllTextAsync(_store.FilePath, content);

        await Assert.ThrowsAnyAsync<Exception>(() => _store.ListAsync(None));
        await Assert.ThrowsAnyAsync<Exception>(() => _store.TrySaveAsync(Make("u"), replaces: null, photo: null, None));

        Assert.Equal(content, await File.ReadAllTextAsync(_store.FilePath));
    }
}

/// <summary>What can be shown about the Cosmos DB side without an emulator.</summary>
public sealed class CosmosPublicationStoreWithoutEmulatorTests
{
    private static readonly CancellationToken None = CancellationToken.None;

    /// <summary>Otherwise a busy store would be a 500, and nobody would be told to try again.</summary>
    [Theory]
    [InlineData("list")]
    [InlineData("get")]
    [InlineData("photo")]
    [InlineData("create")]
    [InlineData("replace")]
    [InlineData("delete")]
    public async Task A_throttled_store_is_translated(string call)
    {
        using var cosmos = new FailingCosmosContainer(HttpStatusCode.TooManyRequests, TimeSpan.FromMilliseconds(1200));
        var store = new CosmosPublicationStore(cosmos.Container);

        var publication = PublicationStoreContract.Make("u");
        var stored = new VersionedPublication(publication, "\"1\"");

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => call switch
        {
            "list" => store.ListAsync(None),
            "get" => store.GetAsync("u", "r-1", None),
            "photo" => store.GetPhotoAsync("u", "r-1", None),
            "create" => store.TrySaveAsync(publication, replaces: null, photo: null, None),
            "replace" => store.TrySaveAsync(publication, stored, photo: null, None),
            _ => (Task)store.TryDeleteAsync(stored, None),
        });

        Assert.Equal(RecipeStoreFailureKind.Throttled, error.Kind);
        if (call != "list")
        {
            // The SDK does not pass the wait on for a query.
            Assert.Equal(TimeSpan.FromMilliseconds(1200), error.RetryAfter);
        }

        Assert.True(cosmos.Requests > 0);
    }

    /// <summary>The repository has no container here, so any attempt to reach the store would throw.</summary>
    [Theory]
    [InlineData("")]
    [InlineData("-photo")]
    public async Task No_recipe_operation_reaches_a_publication(string suffix)
    {
        var repository = new CosmosRecipeRepository(null!, TimeProvider.System);
        var id = "publication-" + new string('0', 64) + suffix;

        Assert.Null(await repository.GetForUpdateAsync("u", id, None));
        Assert.False(await repository.DeleteAsync("u", id, None));
        await Assert.ThrowsAsync<ArgumentException>(() => repository.UpsertAsync(InMemoryRecipeRepository.Sample("u", id), None));
    }

    [Theory]
    [InlineData("https://localhost:8081", typeof(CosmosPublicationStore))]
    [InlineData("", typeof(LocalFilePublicationStore))]
    public void The_app_keeps_publications_where_the_recipes_are(string endpoint, Type expected)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Cosmos:Endpoint"] = endpoint })
            .Build();
        using var services = new ServiceCollection()
            .AddSingleton<IConfiguration>(configuration)
            .AddSingleton(TimeProvider.System)
            .AddInfrastructure(Path.Combine(Path.GetTempPath(), "rv-unused-" + Guid.NewGuid().ToString("N"), "recipes.json"))
            .BuildServiceProvider();

        Assert.IsType(expected, services.GetRequiredService<IPublicationStore>());
    }
}
