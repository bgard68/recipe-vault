using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Account;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// Sharing against a real Cosmos DB (the emulator): <see cref="RecipeShareStoreContract"/>, the two
/// documents as stored (partition, docType, ttl, no token), that recipe operations never see them,
/// and the whole life of a link.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosRecipeShareTests(CosmosEmulatorFixture fixture) : RecipeShareStoreContract
{
    private readonly CosmosRecipeRepository _recipes = fixture.Repository();

    protected override IRecipeShareStore Shares { get; } = new CosmosRecipeShareStore(fixture.Container);

    private RecipeSharingService Sharing => new(_recipes, Shares);

    private SharedRecipeReader Reader => new(_recipes, Shares);

    private async Task<(string UserId, string Token)> ShareOneAsync(string label)
    {
        var userId = TestRecipes.NewUserId(label);
        await _recipes.UpsertAsync(TestRecipes.Make(userId, "r-1"), None);
        var result = await Sharing.TurnOnAsync(userId, "r-1", None);
        Assert.Equal(ShareLinkStatus.Created, result.Status);
        return (userId, result.Token!);
    }

    private async Task<string?> RawAsync(string id, string partition)
    {
        using var response = await fixture.Container.ReadItemStreamAsync(id, new PartitionKey(partition));
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        using var reader = new StreamReader(response.Content);
        return await reader.ReadToEndAsync();
    }

    private Task<string?> RawLookupAsync(string token) =>
        RawAsync(CosmosRecipeShareStore.LookupId, "share:" + ShareToken.Hash(token));

    [Fact]
    public async Task The_stored_documents_hold_the_hash_a_docType_and_never_the_token()
    {
        var (userId, token) = await ShareOneAsync("share-docs");

        var lookup = (await RawLookupAsync(token))!;
        Assert.DoesNotContain(token, lookup, StringComparison.Ordinal);
        var root = JsonDocument.Parse(lookup).RootElement;
        Assert.Equal("share-lookup", root.GetProperty("docType").GetString());
        Assert.Equal(userId, root.GetProperty("ownerId").GetString());
        Assert.False(root.TryGetProperty("ttl", out _), "A confirmed lookup must not expire.");

        var query = new QueryDefinition("SELECT * FROM c WHERE c.docType = 'share'");
        using var iterator = fixture.Container.GetItemQueryIterator<JsonElement>(
            query, requestOptions: new QueryRequestOptions { PartitionKey = new PartitionKey(userId) });
        var record = Assert.Single(await iterator.ReadNextAsync());
        Assert.DoesNotContain(token, record.GetRawText(), StringComparison.Ordinal);
        Assert.Equal(ShareToken.Hash(token), record.GetProperty("tokenHash").GetString());
        Assert.StartsWith("share-", record.GetProperty("id").GetString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_pending_lookup_has_a_ttl_until_it_is_confirmed()
    {
        var token = ShareToken.New();
        var lookup = new ShareLookup(ShareToken.Hash(token), TestRecipes.NewUserId("share-ttl"), "r-1");

        await Shares.AddPendingLookupAsync(lookup, None);
        Assert.Equal(3600, JsonDocument.Parse((await RawLookupAsync(token))!).RootElement.GetProperty("ttl").GetInt32());

        await Shares.ConfirmLookupAsync(lookup, None);
        Assert.False(JsonDocument.Parse((await RawLookupAsync(token))!).RootElement.TryGetProperty("ttl", out _));
    }

    [Fact]
    public async Task Share_documents_are_not_recipes_in_either_partition()
    {
        var (userId, token) = await ShareOneAsync("share-hidden");
        var partition = "share:" + ShareToken.Hash(token);

        Assert.Equal(["r-1"], (await _recipes.ListVersionedByUserAsync(userId, None)).Select(r => r.Recipe.Id));
        Assert.Equal(1, await _recipes.CountByUserAsync(userId, None));

        // Even a user whose id were the lookup's partition could not list, count or delete it.
        Assert.Empty(await _recipes.ListVersionedByUserAsync(partition, None));
        Assert.Equal(0, await _recipes.CountByUserAsync(partition, None));
        Assert.Null(await _recipes.GetForUpdateAsync(partition, CosmosRecipeShareStore.LookupId, None));
        Assert.Equal(0, await new CosmosUserDataEraser(fixture.Container).DeleteAllRecipesAsync(partition, None));
        Assert.Empty(await Shares.ListRecipeIdsAsync(partition, None));
        Assert.NotNull(await Reader.ReadAsync(token, None));
    }

    [Fact]
    public async Task A_link_works_until_it_is_replaced_and_the_new_one_until_it_is_turned_off()
    {
        var (userId, old) = await ShareOneAsync("share-life");
        Assert.Equal("Toast", (await Reader.ReadAsync(old, None))!.Title);

        var current = (await Sharing.TurnOnAsync(userId, "r-1", None)).Token!;
        Assert.Null(await Reader.ReadAsync(old, None));
        Assert.Null(await RawLookupAsync(old));
        Assert.NotNull(await Reader.ReadAsync(current, None));

        await Sharing.TurnOffAsync(userId, "r-1", None);
        Assert.Null(await Reader.ReadAsync(current, None));
        Assert.Null(await RawLookupAsync(current));
        Assert.Empty(await Shares.ListRecipeIdsAsync(userId, None));
    }

    [Fact]
    public async Task Replacements_at_once_leave_at_most_one_working_link_and_nothing_lost()
    {
        var (userId, old) = await ShareOneAsync("share-race");

        var results = await Task.WhenAll(Enumerable.Range(0, 3).Select(_ => Sharing.TurnOnAsync(userId, "r-1", None)));

        Assert.Null(await Reader.ReadAsync(old, None));
        var working = 0;
        foreach (var token in results.Select(r => r.Token).OfType<string>())
        {
            var works = await Reader.ReadAsync(token, None) is not null;
            working += works ? 1 : 0;
            Assert.Equal(works, await RawLookupAsync(token) is not null);
        }

        Assert.InRange(working, 0, 1);
    }

    [Fact]
    public async Task Deleting_all_data_removes_the_records_and_the_lookups()
    {
        var (userId, token) = await ShareOneAsync("share-erase");
        var eraser = new CosmosUserDataEraser(fixture.Container);
        var userData = new UserDataService(eraser, eraser, new CosmosUserDocumentStore(fixture.Container), Sharing);

        Assert.Equal(1, (await userData.DeleteAsync(userId, UserDataParts.Recipes, None)).Recipes);

        Assert.Null(await Reader.ReadAsync(token, None));
        Assert.Null(await RawLookupAsync(token));
        Assert.Empty(await Shares.ListRecipeIdsAsync(userId, None));
        Assert.Equal(0, (await userData.DeleteAsync(userId, UserDataParts.Recipes, None)).Recipes);
    }
}
