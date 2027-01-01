using System.Text.Json.Nodes;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;
using Xunit.Abstractions;

namespace RecipeVault.CosmosTests;

/// <summary>
/// The links against a real Cosmos DB (the emulator): <see cref="BuiltInLinkStoreContract"/>, the document as
/// stored, requests that change it at once, that the released version does not see it, and what it costs.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosBuiltInLinkTests(CosmosEmulatorFixture fixture, ITestOutputHelper output) : BuiltInLinkStoreContract, IDisposable
{
    private const string Id = "publication-builtins";
    private const int MostPublications = 50;

    private static readonly PartitionKey Partition = new("public:recipes");

    private readonly List<CosmosClient> _clients = [];

    protected override IBuiltInLinkStore Store { get; } = new CosmosBuiltInLinkStore(fixture.Container);

    public void Dispose() => _clients.ForEach(client => client.Dispose());

    private async Task<JsonObject> StoredAsync()
    {
        using var response = await fixture.Container.ReadItemStreamAsync(Id, Partition);
        response.EnsureSuccessStatusCode();
        var document = (await JsonNode.ParseAsync(response.Content))!.AsObject();
        foreach (var name in document.Select(p => p.Key).Where(name => name.StartsWith('_')).ToList())
        {
            document.Remove(name);
        }

        return document;
    }

    /// <summary>This run's container, with every response passing <paramref name="handler"/>.</summary>
    private Container Through(RequestHandler handler)
    {
        var (plain, _) = fixture.OwnClient();
        using (plain)
        {
            var options = plain.ClientOptions;
            options.CustomHandlers.Clear();
            options.CustomHandlers.Add(handler);
            options.CustomHandlers.Add(new StripSerializationFormatsHandler());
            var client = new CosmosClient(
                plain.Endpoint.AbsoluteUri, Environment.GetEnvironmentVariable(CosmosEmulatorFixture.KeyVariable)!.Trim(), options);
            _clients.Add(client);
            return client.GetContainer(fixture.DatabaseId, CosmosEmulatorFixture.ContainerId);
        }
    }

    private async Task<List<string>> IdsAsync(QueryDefinition query)
    {
        using var iterator = fixture.Container.GetItemQueryIterator<JsonObject>(
            query, requestOptions: new QueryRequestOptions { PartitionKey = Partition });
        var ids = new List<string>();
        while (iterator.HasMoreResults)
        {
            ids.AddRange((await iterator.ReadNextAsync()).Select(d => (string)d["id"]!));
        }

        return ids;
    }

    [Fact]
    public async Task The_document_holds_what_there_is_and_leaves_out_what_is_empty()
    {
        await SaveNewAsync(Make());

        var expected = new JsonObject
        {
            ["id"] = Id,
            ["userId"] = "public:recipes",
            ["docType"] = "builtin-links",
            ["ownerId"] = "owner",
            ["links"] = new JsonObject
            {
                ["seed-chili"] = new JsonObject
                {
                    ["recipeId"] = "r-1", ["hidden"] = false, ["copiedPhoto"] = "0123456789abcdef", ["keepBoth"] = new JsonArray("r-2", "r-3"),
                },
                ["seed-soup"] = new JsonObject { ["hidden"] = true },
            },
        };
        var stored = await StoredAsync();
        Assert.True(JsonNode.DeepEquals(expected, stored), stored.ToJsonString());
    }

    [Theory]
    [InlineData("owner", true)]
    [InlineData("next-owner", false)]
    public async Task Fields_of_a_newer_version_stay_while_the_owner_does(string nextOwner, bool kept)
    {
        await SaveNewAsync(Make());
        var newer = await StoredAsync();
        newer["later"] = 1;
        newer["links"]!["seed-chili"]!["later"] = 2;
        await fixture.Container.UpsertItemAsync(newer, Partition);

        Assert.True(await Store.TrySaveAsync(Make(nextOwner, "changed"), await Store.GetAsync(None), None));

        var stored = await StoredAsync();
        Assert.Equal("changed", (string?)stored["links"]!["seed-chili"]!["recipeId"]);
        Assert.Equal((kept, kept), (stored.ContainsKey("later"), stored["links"]!["seed-chili"]!.AsObject().ContainsKey("later")));
    }

    /// <summary>Four, because one that loses tries five times: each round one of them wins.</summary>
    [Fact]
    public async Task Requests_at_once_are_merged_and_lose_nothing()
    {
        await StartEmptyAsync();
        var owner = TestRecipes.NewUserId("links-race");
        var recipes = fixture.Repository();
        var publications = new CosmosPublicationStore(fixture.Container);
        var cache = new PublicRecipeCache(publications, new PublishingOwner(() => owner), TimeProvider.System, Store);
        var service = new BuiltInLinkService(Store, recipes, new PublicationRemovalService(publications, recipes, cache, Store), cache);
        var numbers = Enumerable.Range(1, 4).ToList();
        foreach (var number in numbers)
        {
            await recipes.UpsertAsync(TestRecipes.Make(owner, $"r-{number}"), None);
        }

        var results = await Task.WhenAll(numbers.Select(number => service.ChangeAsync(
            owner,
            [
                new BuiltInLinkChange($"seed-{number}") { RecipeId = $"r-{number}" },
                new BuiltInLinkChange("seed-shared") { KeepBoth = [$"r-{number}"] },
            ],
            None)));

        Assert.All(results, result => Assert.Equal(RecipeResultStatus.Ok, result.Status));
        var links = (await Store.GetAsync(None))!.Value.Links;
        Assert.Equal(numbers.Select(number => $"r-{number}"), numbers.Select(number => links[$"seed-{number}"].RecipeId));
        Assert.Equal(numbers.Select(number => $"r-{number}"), links["seed-shared"].KeepBoth.Order(StringComparer.Ordinal));
    }

    /// <summary>The texts of the released version (8bfa757), which may run again after a rollback.</summary>
    [Fact]
    public async Task The_released_version_does_not_find_the_document()
    {
        await SaveNewAsync(Make());
        var publication = PublicationStoreContract.Make(TestRecipes.NewUserId("links-old"));
        Assert.True(await new CosmosPublicationStore(fixture.Container).TrySaveAsync(publication, replaces: null, photo: null, None));

        var listed = await IdsAsync(new QueryDefinition("SELECT * FROM c WHERE c.userId = @partition AND c.docType = @docType")
            .WithParameter("@partition", "public:recipes").WithParameter("@docType", "publication"));
        var recipes = await IdsAsync(new QueryDefinition("SELECT * FROM c WHERE c.userId = @userId AND NOT IS_DEFINED(c.docType)")
            .WithParameter("@userId", "public:recipes"));

        Assert.NotEmpty(listed);
        Assert.DoesNotContain(Id, listed);
        Assert.Empty(recipes);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_publication_says_that_it_shows_the_apps_photo_only_when_it_does(bool appPhoto)
    {
        var store = new CosmosPublicationStore(fixture.Container);
        var publication = PublicationStoreContract.Make(TestRecipes.NewUserId("links-photo")) with { AppPhoto = appPhoto };

        Assert.True(await store.TrySaveAsync(publication, replaces: null, photo: null, None));

        Assert.Equal(appPhoto, (await store.GetAsync(publication.OwnerId, "r-1", None))!.Publication.AppPhoto);
        var id = Assert.Single(await IdsAsync(
            new QueryDefinition("SELECT * FROM c WHERE c.ownerId = @owner").WithParameter("@owner", publication.OwnerId)));
        var document = (await fixture.Container.ReadItemAsync<JsonObject>(id, Partition)).Resource;
        Assert.Equal(appPhoto, document.ContainsKey("appPhoto"));
    }

    /// <summary>As many publications as there can be, each the size of a usual recipe, and a link for each.</summary>
    [Fact]
    public async Task The_public_list_and_a_change_of_the_links_cost_little()
    {
        await StartEmptyAsync();
        var plain = new CosmosPublicationStore(fixture.Container);
        foreach (var left in await plain.ListAsync(None))
        {
            Assert.True(await plain.TryDeleteAsync(left, None));
        }

        var owner = TestRecipes.NewUserId("links-cost");
        foreach (var number in Enumerable.Range(1, MostPublications))
        {
            var publication = PublicationStoreContract.Make(owner, $"r-{number}", $"Recipe {number}");
            publication = publication with
            {
                Content = publication.Content with
                {
                    Ingredients = Enumerable.Range(1, 12).Select(i => new SharedIngredient($"{i}", "2", "cups", $"ingredient number {i}")).ToList(),
                    Steps = Enumerable.Range(1, 8).Select(i => $"Step {i}: " + new string('s', 150)).ToList(),
                    Notes = new string('n', 400),
                },
            };
            Assert.True(await plain.TrySaveAsync(publication, replaces: null, photo: null, None));
        }

        var links = new BuiltInLinks(owner, Enumerable.Range(1, MostPublications).ToDictionary(
            i => $"seed-recipe-{i}", i => new BuiltInLink($"r-{i}", Hidden: false, "0123456789abcdef", [])));
        var recorder = new RequestChargeRecorder();
        var container = Through(recorder);
        var measured = new CosmosBuiltInLinkStore(container);

        Assert.True(await measured.TrySaveAsync(links, replaces: null, None));
        var create = Take(recorder);
        var stored = (await measured.GetAsync(None))!;
        var read = Take(recorder);
        var changed = links with { Links = links.Links.ToDictionary(l => l.Key, l => l.Key == "seed-recipe-7" ? l.Value with { CopiedPhoto = null } : l.Value) };
        Assert.True(await measured.TrySaveAsync(changed, stored, None));
        var replace = Take(recorder);

        var cache = new PublicRecipeCache(
            new CosmosPublicationStore(container), new PublishingOwner(() => owner), TimeProvider.System, measured);
        Assert.Equal(MostPublications, (await cache.GetAsync(None)).Publications.Count);
        var list = Take(recorder);

        output.WriteLine($"Links, {MostPublications} entries: create {create:0.0} RU, read {read:0.0} RU, change with its own read {replace:0.0} RU.");
        output.WriteLine($"Public list, {MostPublications} publications and the links: {list:0.0} RU.");
        Assert.InRange(list, 1, 80);
        Assert.InRange(replace, 1, 80);
    }

    private static double Take(RequestChargeRecorder recorder)
    {
        Assert.True(recorder.Requests > 0);
        var charge = recorder.Charge;
        recorder.Reset();
        return charge;
    }
}
