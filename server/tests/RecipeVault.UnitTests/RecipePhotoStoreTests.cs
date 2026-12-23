using System.Net;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>The in-memory fake against <see cref="RecipePhotoStoreContract"/>.</summary>
public sealed class InMemoryRecipePhotoStoreContractTests : RecipePhotoStoreContract
{
    public InMemoryRecipePhotoStoreContractTests() => Photos = new InMemoryRecipePhotoStore(Recipes);

    protected override IRecipeRepository Recipes { get; } = new InMemoryRecipeRepository();

    protected override IRecipePhotoStore Photos { get; }
}

/// <summary>The local-file store against <see cref="RecipePhotoStoreContract"/>, and what is its own.</summary>
public sealed class LocalFileRecipePhotoStoreTests : RecipePhotoStoreContract, IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-photos-" + Guid.NewGuid().ToString("N"));
    private readonly LocalFileRecipeRepository _recipes;
    private readonly LocalFileRecipePhotoStore _store;

    public LocalFileRecipePhotoStoreTests()
    {
        _recipes = new LocalFileRecipeRepository(RecipeFilePath);
        _store = new LocalFileRecipePhotoStore(RecipeFilePath, _recipes);
    }

    protected override IRecipeRepository Recipes => _recipes;

    protected override IRecipePhotoStore Photos => _store;

    private string RecipeFilePath => Path.Combine(_directory, "recipes.json");

    public void Dispose()
    {
        _store.Dispose();
        _recipes.Dispose();
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    [Fact]
    public async Task Pictures_survive_a_restart_and_are_not_in_the_recipe_file()
    {
        var photo = TestJpeg.Parse(TestJpeg.Canvas);
        var saved = await SaveAsync(await NewRecipeAsync("photo-restart"), photo);

        using var restarted = new LocalFileRecipePhotoStore(RecipeFilePath, _recipes);

        Assert.Equal(photo.Bytes.ToArray(), (await restarted.GetAsync(saved.Recipe.UserId, saved.Recipe.Id, None))!.Jpeg.ToArray());
        Assert.DoesNotContain(
            Convert.ToBase64String(photo.Bytes.Span)[..40], await File.ReadAllTextAsync(RecipeFilePath), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("null")]
    [InlineData("[{\"userId\":")]
    public async Task A_file_that_cannot_be_read_stops_a_save_before_the_recipe_changes(string content)
    {
        var before = await NewRecipeAsync("photo-corrupt");
        await File.WriteAllTextAsync(_store.FilePath, content);

        await Assert.ThrowsAnyAsync<Exception>(
            () => _store.TrySaveAsync(before.Recipe with { Photo = TestJpeg.Photo().Hash }, before.Version, TestJpeg.Photo(), None));

        Assert.Equal(before.Version, (await ReadAsync(before.Recipe))!.Version);
        Assert.Equal(content, await File.ReadAllTextAsync(_store.FilePath));
    }

    [Fact]
    public async Task Fields_a_newer_version_wrote_survive_a_change_to_another_picture()
    {
        await SaveAsync(await NewRecipeAsync("photo-newer"), TestJpeg.Photo(1));
        var file = JsonNode.Parse(await File.ReadAllTextAsync(_store.FilePath))!.AsArray();
        file[0]!["fromNewerVersion"] = "kept";
        await File.WriteAllTextAsync(_store.FilePath, file.ToJsonString());

        await SaveAsync(await NewRecipeAsync("photo-other"), TestJpeg.Photo(2));

        var after = JsonNode.Parse(await File.ReadAllTextAsync(_store.FilePath))!.AsArray();
        Assert.Equal("kept", Assert.Single(after, p => p!["hash"]!.GetValue<string>() == TestJpeg.Photo(1).Hash)!["fromNewerVersion"]!.GetValue<string>());
    }
}

/// <summary>What can be shown about the Cosmos DB side without an emulator.</summary>
public sealed class CosmosRecipePhotoStoreWithoutEmulatorTests
{
    private static readonly CancellationToken None = CancellationToken.None;

    /// <summary>
    /// The calls that are point operations. The other two are queries, for which the SDK first reads
    /// the container's own description, and <see cref="FailingCosmosContainer"/> does not serve that.
    /// </summary>
    private static readonly Dictionary<string, Func<IRecipePhotoStore, Task>> Operations = new()
    {
        ["read"] = store => store.GetAsync("u", "r-1", None),
        ["save"] = store => store.TrySaveAsync(InMemoryRecipeRepository.Sample("u", "r-1"), "\"v1\"", TestJpeg.Photo(), None),
        ["remove"] = store => store.TryRemoveAsync(InMemoryRecipeRepository.Sample("u", "r-1"), "\"v1\"", None),
        ["delete"] = store => store.DeleteAsync("u", "r-1", "\"v1\"", None),
    };

    public static TheoryData<string> PointOperations => [.. Operations.Keys];

    [Theory]
    [MemberData(nameof(PointOperations))]
    public async Task A_throttled_store_is_translated_with_its_retry_hint(string operation)
    {
        using var cosmos = new FailingCosmosContainer(HttpStatusCode.TooManyRequests, TimeSpan.FromMilliseconds(1200));

        var error = await Assert.ThrowsAsync<RecipeStoreException>(
            () => Operations[operation](new CosmosRecipePhotoStore(cosmos.Container)));

        Assert.Equal(RecipeStoreFailureKind.Throttled, error.Kind);
        Assert.Equal(TimeSpan.FromMilliseconds(1200), error.RetryAfter);
        Assert.True(cosmos.Requests > 0);
    }

    [Theory]
    [MemberData(nameof(PointOperations))]
    public async Task An_unavailable_store_is_translated(string operation)
    {
        using var cosmos = new FailingCosmosContainer(HttpStatusCode.ServiceUnavailable);

        var error = await Assert.ThrowsAsync<RecipeStoreException>(
            () => Operations[operation](new CosmosRecipePhotoStore(cosmos.Container)));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.True(cosmos.Requests > 0);
    }

    /// <summary>
    /// No recipe operation reaches a picture's document. The repository has no container here, so any
    /// attempt to reach the store would throw.
    /// </summary>
    [Fact]
    public async Task No_recipe_operation_reaches_a_picture()
    {
        var repository = new CosmosRecipeRepository(null!, TimeProvider.System);
        var id = "photo-" + new string('0', 64);
        var recipe = InMemoryRecipeRepository.Sample("u", id);

        Assert.Null(await repository.GetForUpdateAsync("u", id, None));
        Assert.Empty(await repository.GetManyAsync("u", [id], None));
        Assert.False(await repository.DeleteAsync("u", id, None));
        Assert.Equal(DeleteStatus.NotFound, await repository.DeleteIfMatchAsync("u", id, "\"v\"", None));
        Assert.Equal(ReplaceStatus.NotFound, (await repository.ReplaceAsync(recipe, "\"v\"", None)).Status);
        await Assert.ThrowsAsync<ArgumentException>(() => repository.UpsertAsync(recipe, None));
    }

    [Theory]
    [InlineData("https://localhost:8081", typeof(CosmosRecipePhotoStore))]
    [InlineData("", typeof(LocalFileRecipePhotoStore))]
    public void The_app_keeps_pictures_where_the_recipes_are(string endpoint, Type expected)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Cosmos:Endpoint"] = endpoint })
            .Build();
        using var services = new ServiceCollection()
            .AddSingleton<IConfiguration>(configuration)
            .AddSingleton(TimeProvider.System)
            .AddInfrastructure(Path.Combine(Path.GetTempPath(), "rv-unused-" + Guid.NewGuid().ToString("N"), "recipes.json"))
            .BuildServiceProvider();

        Assert.IsType(expected, services.GetRequiredService<IRecipePhotoStore>());
    }
}
