using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// The meal plan and the shopping list in a real Cosmos DB (the emulator): the same
/// <see cref="UserDocumentStoreContract"/> the other stores pass, the document as stored, and that
/// no recipe operation can see or touch one.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosUserDocumentTests(CosmosEmulatorFixture fixture) : UserDocumentStoreContract
{
    private const string PlanId = "userdoc-meal-plan";

    protected override IUserDocumentStore Store { get; } = new CosmosUserDocumentStore(fixture.Container);

    [Fact]
    public async Task A_document_is_stored_in_its_users_partition_with_a_docType_and_its_etag_is_the_version()
    {
        var user = TestRecipes.NewUserId("doc-stored");
        var version = await Store.TryCreateAsync(user, Plan, PlanOf("Soup"), None);

        using var response = await fixture.Container.ReadItemStreamAsync(PlanId, new PartitionKey(user));

        response.EnsureSuccessStatusCode();
        Assert.Equal(version, response.Headers.ETag);
        using var document = await JsonDocument.ParseAsync(response.Content);
        var root = document.RootElement;
        var ownProperties = root.EnumerateObject().Select(p => p.Name).Where(n => !n.StartsWith('_')).Order(StringComparer.Ordinal);
        Assert.Equal(["content", "docType", "id", "userId"], ownProperties);
        Assert.Equal("user-document", root.GetProperty("docType").GetString());
        Assert.Equal("Soup", root.GetProperty("content").GetProperty("entries")[0].GetProperty("title").GetString());
    }

    [Fact]
    public async Task A_document_is_invisible_to_every_recipe_operation()
    {
        var user = TestRecipes.NewUserId("doc-hidden");
        var repository = fixture.Repository();
        await repository.UpsertAsync(TestRecipes.Make(user, "r-1"), None);
        await Store.TryCreateAsync(user, Plan, PlanOf("Soup"), None);

        Assert.Equal(["r-1"], (await repository.ListVersionedByUserAsync(user, None)).Select(r => r.Recipe.Id));
        Assert.Equal(1, await repository.CountByUserAsync(user, None));
        var page = await new CosmosRecipePages(fixture.Container).ReadPageAsync(user, new RecipeQuery(Search: "soup"), 10, null, None);
        Assert.Empty(page!.Recipes);
        Assert.Empty(await repository.GetManyAsync(user, [PlanId], None));
        Assert.Null(await repository.GetForUpdateAsync(user, PlanId, None));
        Assert.Equal(ReplaceStatus.NotFound, (await repository.ReplaceAsync(TestRecipes.Make(user, PlanId), "\"any\"", None)).Status);
        Assert.False(await repository.DeleteAsync(user, PlanId, None));
        await Assert.ThrowsAsync<ArgumentException>(() => repository.UpsertAsync(TestRecipes.Make(user, PlanId), None));

        // Deleting every recipe, or every key record, leaves it; deleting it leaves the recipes.
        var eraser = new CosmosUserDataEraser(fixture.Container);
        Assert.Equal(0, await eraser.DeleteAllRecordsAsync(user, None));
        Assert.Equal(1, await eraser.DeleteAllRecipesAsync(user, None));
        Assert.NotNull(await Store.GetAsync<MealPlan>(user, Plan, None));
        await repository.UpsertAsync(TestRecipes.Make(user, "r-2"), None);
        await Store.DeleteAsync(user, Plan, None);
        Assert.Null(await Store.GetAsync<MealPlan>(user, Plan, None));
        Assert.Equal(1, await repository.CountByUserAsync(user, None));
    }
}
