using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>The in-memory fake against <see cref="RecipeShareStoreContract"/>.</summary>
public sealed class InMemoryRecipeShareStoreContractTests : RecipeShareStoreContract
{
    protected override IRecipeShareStore Shares { get; } = new InMemoryRecipeShareStore();
}

/// <summary>The local-file store against <see cref="RecipeShareStoreContract"/>, and what is its own.</summary>
public sealed class LocalFileRecipeShareStoreTests : RecipeShareStoreContract, IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-shares-" + Guid.NewGuid().ToString("N"));
    private readonly FakeTimeProvider _clock = new(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero));
    private readonly LocalFileRecipeShareStore _store;

    public LocalFileRecipeShareStoreTests() => _store = new LocalFileRecipeShareStore(RecipeFilePath, _clock);

    protected override IRecipeShareStore Shares => _store;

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
    public async Task A_pending_lookup_expires_and_a_confirmed_one_does_not()
    {
        var left = new ShareLookup(NewHash(), "u", "r-1");
        var kept = new ShareLookup(NewHash(), "u", "r-2");
        await _store.AddPendingLookupAsync(left, None);
        await _store.AddPendingLookupAsync(kept, None);
        await _store.ConfirmLookupAsync(kept, None);

        _clock.Advance(IRecipeShareStore.PendingLifetime);

        Assert.Null(await _store.GetLookupAsync(left.TokenHash, None));
        Assert.False(await _store.ConfirmLookupAsync(left, None));
        Assert.Equal(kept, await _store.GetLookupAsync(kept.TokenHash, None));
    }

    [Fact]
    public async Task Shares_survive_a_restart()
    {
        var share = new RecipeShare("u", "r-1", NewHash(), "2026-01-02T03:04:05.000Z");
        await _store.TrySaveAsync(share, null, None);

        using var restarted = new LocalFileRecipeShareStore(RecipeFilePath, _clock);

        Assert.Equal(share, (await restarted.GetAsync("u", "r-1", None))!.Share);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("null")]
    public async Task A_file_of_another_shape_is_an_error_and_is_left_alone(string content)
    {
        Directory.CreateDirectory(_directory);
        await File.WriteAllTextAsync(_store.FilePath, content);

        await Assert.ThrowsAsync<InvalidDataException>(() => _store.GetAsync("u", "r-1", None));
        Assert.Equal(content, await File.ReadAllTextAsync(_store.FilePath));
    }
}

/// <summary>What can be shown about the Cosmos DB side without an emulator.</summary>
public sealed class CosmosShareReservedIdTests
{
    private static readonly CancellationToken None = CancellationToken.None;

    /// <summary>
    /// Even for a "user" whose id is a lookup's partition, no recipe operation reaches a share
    /// document. The repository has no container here, so any attempt to reach the store would throw.
    /// </summary>
    [Theory]
    [InlineData("share-lookup")]
    [InlineData("share-0000000000000000000000000000000000000000000000000000000000000000")]
    public async Task No_recipe_operation_reaches_a_share_document(string id)
    {
        var repository = new CosmosRecipeRepository(null!, TimeProvider.System);
        var userId = ShareLookup.PartitionFor(ShareToken.Hash("any"));
        var recipe = InMemoryRecipeRepository.Sample(userId, id);

        Assert.Null(await repository.GetForUpdateAsync(userId, id, None));
        Assert.Empty(await repository.GetManyAsync(userId, [id], None));
        Assert.False(await repository.DeleteAsync(userId, id, None));
        Assert.Equal(DeleteStatus.NotFound, await repository.DeleteIfMatchAsync(userId, id, "\"v\"", None));
        Assert.Equal(ReplaceStatus.NotFound, (await repository.ReplaceAsync(recipe, "\"v\"", None)).Status);
        await Assert.ThrowsAsync<ArgumentException>(() => repository.UpsertAsync(recipe, None));
    }

    [Theory]
    [InlineData("https://localhost:8081", typeof(CosmosRecipeShareStore))]
    [InlineData("", typeof(LocalFileRecipeShareStore))]
    public void The_app_keeps_shares_where_the_recipes_are(string endpoint, Type expected)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Cosmos:Endpoint"] = endpoint })
            .Build();
        using var services = new ServiceCollection()
            .AddSingleton<IConfiguration>(configuration)
            .AddSingleton(TimeProvider.System)
            .AddInfrastructure(Path.Combine(Path.GetTempPath(), "rv-unused-" + Guid.NewGuid().ToString("N"), "recipes.json"))
            .BuildServiceProvider();

        Assert.IsType(expected, services.GetRequiredService<IRecipeShareStore>());
    }
}
