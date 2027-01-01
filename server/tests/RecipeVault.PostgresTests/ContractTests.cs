using System.Text.Json;
using System.Text.Json.Nodes;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.StoredForm;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>PostgreSQL against <see cref="RecipeRepositoryContract"/>, the same assertions every other store passes.</summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresRecipeRepositoryContractTests(PostgresFixture fixture) : RecipeRepositoryContract
{
    protected override IRecipeRepository Store { get; } = new PostgresRecipeRepository(fixture.Database, TimeProvider.System);

    /// <summary>One of every other kind a user's partition can hold.</summary>
    protected override async Task<IReadOnlyList<string>> AddNonRecipeRecordsAsync(string userId)
    {
        var ids = (await base.AddNonRecipeRecordsAsync(userId)).ToList();
        foreach (var (id, docType) in new[]
        {
            ("idem-1", "idempotency"), ("userdoc-meal-plan", "user-document"), ("share-1", "share"), ("photo-1", "photo"), ("deleted-1", "deleted-recipe"),
        })
        {
            await fixture.PutAsync(userId, id, docType, new JsonObject { ["id"] = id, ["userId"] = userId, ["docType"] = docType });
            ids.Add(id);
        }

        return ids;
    }
}

/// <summary>PostgreSQL against <see cref="RecipePhotoStoreContract"/>.</summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresRecipePhotoContractTests(PostgresFixture fixture) : RecipePhotoStoreContract
{
    protected override IRecipePhotoStore Photos { get; } = new PostgresRecipePhotoStore(fixture.Database);

    protected override IRecipeRepository Recipes { get; } = new PostgresRecipeRepository(fixture.Database, TimeProvider.System);
}

/// <summary>PostgreSQL against <see cref="UserDocumentStoreContract"/>.</summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresUserDocumentContractTests(PostgresFixture fixture) : UserDocumentStoreContract
{
    protected override IUserDocumentStore Store { get; } = new PostgresUserDocumentStore(fixture.Database);
}

/// <summary>
/// PostgreSQL against <see cref="StoredShapeListContract"/>: documents another version of the app wrote.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresStoredShapeTests : StoredShapeListContract
{
    private readonly PostgresFixture _fixture;

    public PostgresStoredShapeTests(PostgresFixture fixture)
    {
        _fixture = fixture;
        Recipes = new PostgresRecipeRepository(fixture.Database, TimeProvider.System);
        Pages = new PostgresRecipePages(fixture.Database);
        Documents = new PostgresUserDocumentStore(fixture.Database);
        Shares = new PostgresRecipeShareStore(fixture.Database, TimeProvider.System);
    }

    protected override IRecipeRepository Recipes { get; }

    protected override IRecipePageReader Pages { get; }

    protected override IUserDocumentStore Documents { get; }

    protected override IRecipeShareStore Shares { get; }

    /// <summary>Sorted by what the app itself would sort it by, which has a default when the recipe has no date.</summary>
    protected override Task PutRecipeAsync(JsonObject recipe) =>
        _fixture.PutAsync(
            (string)recipe["userId"]!,
            (string)recipe["id"]!,
            DocumentTypes.Recipe,
            recipe,
            StoredDocument<Recipe>.Read(JsonSerializer.SerializeToElement(recipe)).Value.UpdatedAt);

    protected override Task<JsonObject> StoredRecipeAsync(string userId, string id) => _fixture.StoredAsync(userId, id);

    protected override Task PutDocumentAsync(string userId, string kind, JsonObject content) =>
        _fixture.PutAsync(userId, "userdoc-" + kind, "user-document", CosmosDocuments.UserDocument(userId, kind, content));

    protected override Task<JsonObject> StoredDocumentAsync(string userId, string kind) => _fixture.StoredAsync(userId, "userdoc-" + kind);

    protected override async Task PutShareAsync(RecipeShare share, string withoutInRecord, string withoutInLookup)
    {
        await _fixture.PutAsync(
            share.UserId, ShareIds.RecordId(share.RecipeId), "share", CosmosDocuments.ShareRecord(share, withoutInRecord));
        await _fixture.PutAsync(
            ShareLookup.PartitionFor(share.TokenHash), ShareIds.LookupId, "share-lookup",
            CosmosDocuments.ShareLookup(share, withoutInLookup));
    }
}
