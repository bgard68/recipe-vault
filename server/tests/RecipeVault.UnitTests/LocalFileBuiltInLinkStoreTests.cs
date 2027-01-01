using System.Net;
using System.Text.Json.Nodes;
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

/// <summary>
/// The local-file store against <see cref="BuiltInLinkStoreContract"/>, and its file; and that the local
/// publications remember whose photo they show.
/// </summary>
public sealed class LocalFileBuiltInLinkStoreTests : BuiltInLinkStoreContract, IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-links-" + Guid.NewGuid().ToString("N"));
    private readonly LocalFileBuiltInLinkStore _store;

    public LocalFileBuiltInLinkStoreTests() => _store = new LocalFileBuiltInLinkStore(RecipeFilePath);

    protected override IBuiltInLinkStore Store => _store;

    private string RecipeFilePath => Path.Combine(_directory, "recipes.json");

    public void Dispose()
    {
        _store.Dispose();
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    private async Task<JsonObject> StoredAsync() => JsonNode.Parse(await File.ReadAllTextAsync(_store.FilePath))!.AsObject();

    [Fact]
    public async Task The_links_survive_a_restart_and_no_file_is_left_without_them()
    {
        var saved = await SaveNewAsync(Make());

        using var restarted = new LocalFileBuiltInLinkStore(RecipeFilePath);
        var read = (await restarted.GetAsync(None))!;

        AssertSame(Make(), read.Value);
        Assert.Equal(saved.Version, read.Version);
        Assert.True(await restarted.TryDeleteAsync(read, None));
        Assert.False(File.Exists(_store.FilePath));
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("null")]
    [InlineData("{\"ownerId\":")]
    public async Task A_file_that_cannot_be_read_is_an_error_and_stays_as_it_is(string content)
    {
        Directory.CreateDirectory(_directory);
        await File.WriteAllTextAsync(_store.FilePath, content);

        await Assert.ThrowsAnyAsync<Exception>(() => _store.GetAsync(None));
        await Assert.ThrowsAnyAsync<Exception>(() => _store.TrySaveAsync(Make(), replaces: null, None));
        await Assert.ThrowsAnyAsync<Exception>(() => _store.TryDeleteAsync(new VersionedBuiltInLinks(Make(), "1"), None));

        Assert.Equal(content, await File.ReadAllTextAsync(_store.FilePath));
    }

    [Theory]
    [InlineData("owner", true)]
    [InlineData("next-owner", false)]
    public async Task Fields_of_a_newer_version_stay_while_the_owner_does(string nextOwner, bool kept)
    {
        await SaveNewAsync(Make());
        var file = await StoredAsync();
        file["later"] = 1;
        file["links"]!["seed-chili"]!["later"] = 2;
        await File.WriteAllTextAsync(_store.FilePath, file.ToJsonString());

        Assert.True(await _store.TrySaveAsync(Make(nextOwner, "changed"), await _store.GetAsync(None), None));

        var stored = await StoredAsync();
        Assert.Equal("changed", (string?)stored["links"]!["seed-chili"]!["recipeId"]);
        Assert.Equal((kept, kept), (stored.ContainsKey("later"), stored["links"]!["seed-chili"]!.AsObject().ContainsKey("later")));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_publication_says_that_it_shows_the_apps_photo_only_when_it_does(bool appPhoto)
    {
        using var publications = new LocalFilePublicationStore(RecipeFilePath);
        var publication = PublicationStoreContract.Make("owner") with { AppPhoto = appPhoto };

        Assert.True(await publications.TrySaveAsync(publication, replaces: null, photo: null, None));

        Assert.Equal(appPhoto, (await publications.GetAsync("owner", "r-1", None))!.Publication.AppPhoto);
        var row = JsonNode.Parse(await File.ReadAllTextAsync(publications.FilePath))!.AsArray()[0]!.AsObject();
        Assert.Equal(appPhoto, row.ContainsKey("appPhoto"));
    }
}

/// <summary>The Cosmos DB store's own code over documents kept in this process.</summary>
public sealed class CosmosBuiltInLinkStoreInProcessTests : BuiltInLinkStoreContract, IDisposable
{
    private readonly InProcessCosmosDatabase _cosmos = new();

    public CosmosBuiltInLinkStoreInProcessTests() => Store = new CosmosBuiltInLinkStore(_cosmos.Container);

    protected override IBuiltInLinkStore Store { get; }

    public void Dispose() => _cosmos.Dispose();

    /// <summary>One that lacks its links or a link's fields was written by hand, or by a version that left them out.</summary>
    [Fact]
    public async Task A_document_with_fields_missing_is_read_with_their_defaults()
    {
        _cosmos.Put(new JsonObject
        {
            ["id"] = "publication-builtins",
            ["userId"] = "public:recipes",
            ["docType"] = "builtin-links",
            ["ownerId"] = "owner",
            ["links"] = new JsonObject { ["seed-chili"] = new JsonObject(), ["seed-soup"] = null },
        });

        var link = Assert.Single((await Store.GetAsync(None))!.Value.Links);

        Assert.Equal("seed-chili", link.Key);
        Assert.Equal((null, false, null, 0), (link.Value.RecipeId, link.Value.Hidden, link.Value.CopiedPhoto, link.Value.KeepBoth.Count));
    }
}

/// <summary>What can be shown about the Cosmos DB side without any database.</summary>
public sealed class CosmosBuiltInLinkStoreWithoutEmulatorTests
{
    private static readonly CancellationToken None = CancellationToken.None;

    /// <summary>Otherwise a busy store would be a 500, and nobody would be told to try again.</summary>
    [Theory]
    [InlineData("get")]
    [InlineData("create")]
    [InlineData("replace")]
    [InlineData("delete")]
    public async Task A_throttled_store_is_translated(string call)
    {
        using var cosmos = new FailingCosmosContainer(HttpStatusCode.TooManyRequests, TimeSpan.FromMilliseconds(1200));
        var store = new CosmosBuiltInLinkStore(cosmos.Container);
        var links = new BuiltInLinks("u", new Dictionary<string, BuiltInLink>());
        var stored = new VersionedBuiltInLinks(links, "\"1\"");

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => call switch
        {
            "get" => store.GetAsync(None),
            "create" => store.TrySaveAsync(links, replaces: null, None),
            "replace" => store.TrySaveAsync(links, stored, None),
            _ => (Task)store.TryDeleteAsync(stored, None),
        });

        Assert.Equal((RecipeStoreFailureKind.Throttled, TimeSpan.FromMilliseconds(1200)), (error.Kind, error.RetryAfter));
        Assert.True(cosmos.Requests > 0);
    }

    /// <summary>The repository has no container here, so any attempt to reach the store would throw.</summary>
    [Fact]
    public async Task No_recipe_operation_reaches_the_links()
    {
        var repository = new CosmosRecipeRepository(null!, TimeProvider.System);

        Assert.Null(await repository.GetForUpdateAsync("u", CosmosBuiltInLinkStore.DocumentId, None));
        Assert.False(await repository.DeleteAsync("u", CosmosBuiltInLinkStore.DocumentId, None));
    }

    [Theory]
    [InlineData("https://localhost:8081", typeof(CosmosBuiltInLinkStore))]
    [InlineData("", typeof(LocalFileBuiltInLinkStore))]
    public void The_app_keeps_the_links_where_the_recipes_are(string endpoint, Type expected)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Cosmos:Endpoint"] = endpoint })
            .Build();
        using var services = new ServiceCollection()
            .AddSingleton<IConfiguration>(configuration)
            .AddSingleton(TimeProvider.System)
            .AddInfrastructure(Path.Combine(Path.GetTempPath(), "rv-unused-" + Guid.NewGuid().ToString("N"), "recipes.json"))
            .BuildServiceProvider();

        Assert.IsType(expected, services.GetRequiredService<IBuiltInLinkStore>());
    }
}
