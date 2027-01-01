using System.Text.Json.Nodes;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// The links in PostgreSQL: <see cref="BuiltInLinkStoreContract"/>, the document as stored, that nobody
/// else's documents are touched, and requests that change it at once.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresBuiltInLinkStoreTests(PostgresFixture fixture) : BuiltInLinkStoreContract
{
    private const string Partition = "public:recipes";
    private const string Id = "publication-builtins";

    private readonly PostgresRecipeRepository _recipes = new(fixture.Database, TimeProvider.System);
    private readonly PostgresPublicationStore _publications = new(fixture.Database);

    protected override IBuiltInLinkStore Store { get; } = new PostgresBuiltInLinkStore(fixture.Database);

    private Task<string> AllButTheLinksAsync(string userId) =>
        fixture.AdminValueAsync<string>(
            "SELECT string_agg(d::text, chr(10) ORDER BY partition, id) FROM recipevault.documents d WHERE partition IN ($1, $2) AND id <> $3",
            userId, Partition, Id);

    [Fact]
    public async Task The_document_holds_what_there_is_and_leaves_out_what_is_empty()
    {
        await SaveNewAsync(Make());

        var expected = new JsonObject
        {
            ["id"] = Id,
            ["userId"] = Partition,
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
        var stored = await fixture.StoredAsync(Partition, Id);
        Assert.True(JsonNode.DeepEquals(expected, stored), stored.ToJsonString());
    }

    [Theory]
    [InlineData("owner", true)]
    [InlineData("next-owner", false)]
    public async Task Fields_of_a_newer_version_stay_while_the_owner_does(string nextOwner, bool kept)
    {
        await SaveNewAsync(Make());
        var newer = await fixture.StoredAsync(Partition, Id);
        newer["later"] = 1;
        newer["links"]!["seed-chili"]!["later"] = 2;
        await fixture.PutAsync(Partition, Id, "builtin-links", newer);

        Assert.True(await Store.TrySaveAsync(Make(nextOwner, "changed"), await Store.GetAsync(None), None));

        var stored = await fixture.StoredAsync(Partition, Id);
        Assert.Equal("changed", (string?)stored["links"]!["seed-chili"]!["recipeId"]);
        Assert.Equal((kept, kept), (stored.ContainsKey("later"), stored["links"]!["seed-chili"]!.AsObject().ContainsKey("later")));
    }

    [Fact]
    public async Task No_method_reaches_a_users_documents_or_the_publications()
    {
        await StartEmptyAsync();
        var user = TestRecipes.NewUserId("links-victim");
        await _recipes.UpsertAsync(TestRecipes.Make(user, "r-1"), None);
        Assert.True(await _publications.TrySaveAsync(PublicationStoreContract.Make(user), replaces: null, photo: null, None));
        var links = Make(user);

        await PostgresSharedStoreSteps.AssertEveryMethodLeavesAsync<IBuiltInLinkStore>(
            () => AllButTheLinksAsync(user),
            (nameof(IBuiltInLinkStore.TrySaveAsync), async () => Assert.True(await Store.TrySaveAsync(links, replaces: null, None))),
            (nameof(IBuiltInLinkStore.TrySaveAsync), async () => Assert.True(await Store.TrySaveAsync(links, await Store.GetAsync(None), None))),
            (nameof(IBuiltInLinkStore.GetAsync), async () => AssertSame(links, (await Store.GetAsync(None))!.Value)),
            (nameof(IBuiltInLinkStore.TryDeleteAsync), async () => Assert.True(await Store.TryDeleteAsync((await Store.GetAsync(None))!, None))));
    }

    /// <summary>Another owner who knows no version, or an old one, changes nothing.</summary>
    [Fact]
    public async Task Another_owner_cannot_take_the_document_without_its_version()
    {
        var first = await SaveNewAsync(Make());
        Assert.True(await Store.TrySaveAsync(Make(recipeId: "second"), first, None));
        var before = await fixture.StoredAsync(Partition, Id);

        Assert.False(await Store.TrySaveAsync(Make("somebody-else"), replaces: null, None));
        Assert.False(await Store.TrySaveAsync(Make("somebody-else"), first, None));
        Assert.False(await Store.TryDeleteAsync(first, None));

        Assert.Equal(before.ToJsonString(), (await fixture.StoredAsync(Partition, Id)).ToJsonString());
    }

    [Fact]
    public async Task It_is_neither_a_publication_nor_a_recipe()
    {
        await SaveNewAsync(Make(TestRecipes.NewUserId("links-list")));

        Assert.DoesNotContain(await _publications.ListAsync(None), p => p.Publication.OwnerId.StartsWith("links-list", StringComparison.Ordinal));
        Assert.Empty(await _recipes.ListVersionedByUserAsync(Partition, None));
        Assert.Null(await _recipes.GetForUpdateAsync(Partition, Id, None));
        Assert.False(await _recipes.DeleteAsync(Partition, Id, None));
        Assert.NotNull(await Store.GetAsync(None));
    }

    [Theory]
    [InlineData("save", false, false)]
    [InlineData("save", true, false)]
    [InlineData("delete", false, false)]
    [InlineData("delete", true, true)]
    public async Task A_call_behind_a_change_or_a_delete_sees_what_that_one_left(string call, bool deleted, bool expected)
    {
        var stored = await SaveNewAsync(Make());
        await using var holder = await Holder.StartAsync(fixture);
        await (deleted ? holder.DeleteAsync(Partition, Id) : holder.ChangeAsync(Partition, Id));

        Assert.Equal(expected, await fixture.BehindAsync(holder, () => call == "save"
            ? Store.TrySaveAsync(Make(recipeId: "lost"), stored, None)
            : Store.TryDeleteAsync(stored, None)));

        var left = await Store.GetAsync(None);
        Assert.Equal(deleted ? null : "\"theirs\"", left?.Version);
        Assert.Equal(deleted ? null : "r-1", left?.Value.Links["seed-chili"].RecipeId);
    }

    [Fact]
    public async Task A_first_save_behind_another_first_save_loses()
    {
        await StartEmptyAsync();
        await using var holder = await Holder.StartAsync(fixture);
        await holder.InsertAsync(Partition, Id, "builtin-links", """{"ownerId":"theirs","links":{}}""");

        Assert.False(await fixture.BehindAsync(holder, () => Store.TrySaveAsync(Make(), replaces: null, None)));

        Assert.Equal("theirs", (await Store.GetAsync(None))!.Value.OwnerId);
    }

    /// <summary>Four, because one that loses tries five times: each round one of them wins.</summary>
    [Fact]
    public async Task Requests_at_once_are_merged_and_lose_nothing()
    {
        await StartEmptyAsync();
        var owner = TestRecipes.NewUserId("links-race");
        var cache = new PublicRecipeCache(_publications, new PublishingOwner(() => owner), TimeProvider.System, Store);
        var service = new BuiltInLinkService(Store, _recipes, new PublicationRemovalService(_publications, _recipes, cache, Store), cache);
        var numbers = Enumerable.Range(1, 4).ToList();
        foreach (var number in numbers)
        {
            await _recipes.UpsertAsync(TestRecipes.Make(owner, $"r-{number}"), None);
        }

        var results = await Task.WhenAll(numbers.Select(number => Task.Run(() => service.ChangeAsync(
            owner,
            [
                new BuiltInLinkChange($"seed-{number}") { RecipeId = $"r-{number}" },
                new BuiltInLinkChange("seed-shared") { KeepBoth = [$"r-{number}"] },
            ],
            None))));

        Assert.All(results, result => Assert.Equal(RecipeResultStatus.Ok, result.Status));
        var links = (await Store.GetAsync(None))!.Value.Links;
        Assert.Equal(numbers.Select(number => $"r-{number}"), numbers.Select(number => links[$"seed-{number}"].RecipeId));
        Assert.Equal(numbers.Select(number => $"r-{number}"), links["seed-shared"].KeepBoth.Order(StringComparer.Ordinal));
    }
}
