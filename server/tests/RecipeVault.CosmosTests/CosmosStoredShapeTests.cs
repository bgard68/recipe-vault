using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// Documents another version of the app wrote, in a real Cosmos DB (the emulator): the same
/// <see cref="StoredShapeListContract"/> the local file passes. It also shows what only the real
/// database can: that a recipe without <c>updatedAt</c>, which the list is ordered by, is listed.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosStoredShapeTests(CosmosEmulatorFixture fixture) : StoredShapeListContract
{
    protected override IRecipeRepository Recipes { get; } = fixture.Repository();

    protected override IRecipePageReader Pages { get; } = new CosmosRecipePages(fixture.Container);

    protected override IUserDocumentStore Documents { get; } = new CosmosUserDocumentStore(fixture.Container);

    protected override IRecipeShareStore Shares { get; } = new CosmosRecipeShareStore(fixture.Container);

    protected override Task PutRecipeAsync(JsonObject recipe) => PutAsync(recipe);

    protected override Task<JsonObject> StoredRecipeAsync(string userId, string id) => StoredAsync(userId, id);

    protected override Task PutDocumentAsync(string userId, string kind, JsonObject content) =>
        PutAsync(CosmosDocuments.UserDocument(userId, kind, content));

    protected override Task<JsonObject> StoredDocumentAsync(string userId, string kind) => StoredAsync(userId, "userdoc-" + kind);

    protected override async Task PutShareAsync(RecipeShare share, string withoutInRecord, string withoutInLookup)
    {
        await PutAsync(CosmosDocuments.ShareRecord(share, withoutInRecord));
        await PutAsync(CosmosDocuments.ShareLookup(share, withoutInLookup));
    }

    /// <summary>
    /// Most bytes a document of these tests may have: a save of 1 MB sometimes crashes the emulator,
    /// and every test after it then fails too (see <see cref="EmulatorLargeBatch"/>).
    /// </summary>
    private const int MaxDocumentBytes = 60_000;

    private async Task PutAsync(JsonObject document)
    {
        using var body = new MemoryStream(Encoding.UTF8.GetBytes(document.ToJsonString()));
        Assert.InRange(body.Length, 1, MaxDocumentBytes);
        using var response = await fixture.Container.UpsertItemStreamAsync(body, new PartitionKey((string)document["userId"]!));
        response.EnsureSuccessStatusCode();
    }

    /// <summary>The document as stored, without the five properties Cosmos DB itself adds.</summary>
    private async Task<JsonObject> StoredAsync(string partition, string id)
    {
        using var response = await fixture.Container.ReadItemStreamAsync(id, new PartitionKey(partition));
        response.EnsureSuccessStatusCode();
        var document = (await JsonNode.ParseAsync(response.Content))!.AsObject();
        foreach (var property in new[] { "_rid", "_self", "_etag", "_attachments", "_ts" })
        {
            document.Remove(property);
        }

        return document;
    }
}
