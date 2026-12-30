using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Account;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// The users' own pictures against a real Cosmos DB (the emulator): <see cref="RecipePhotoStoreContract"/>,
/// the document as stored, that recipe operations never see it, that picture and recipe change
/// together, and that no way to delete a recipe leaves one behind.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosRecipePhotoTests(CosmosEmulatorFixture fixture) : RecipePhotoStoreContract
{
    private readonly CosmosRecipeRepository _recipes = fixture.Repository();

    protected override IRecipeRepository Recipes => _recipes;

    protected override IRecipePhotoStore Photos { get; } = new CosmosRecipePhotoStore(fixture.Container);

    private RecipePhotoService Service => new(_recipes, Photos, TimeProvider.System);

    private sealed class OneSample : ISampleRecipeSource
    {
        public IReadOnlyList<Recipe> ForUser(string userId) => [TestRecipes.Make(userId, "seed-1", "Sample")];
    }

    private RecipeRemovalService Removal
    {
        get
        {
            var sharing = new RecipeSharingService(_recipes, new CosmosRecipeShareStore(fixture.Container));
            var recipes = new RecipeService(_recipes, new OneSample(), TimeProvider.System);
            var eraser = new CosmosUserDataEraser(fixture.Container);
            return new RecipeRemovalService(
                new RecipeDeletionService(recipes, sharing),
                new SampleRestoreService(recipes, sharing),
                new UserDataService(eraser, eraser, new CosmosUserDocumentStore(fixture.Container), sharing),
                Service);
        }
    }

    /// <summary>Every document of the user, whatever it is.</summary>
    private async Task<List<JsonElement>> DocumentsAsync(string userId)
    {
        using var iterator = fixture.Container.GetItemQueryIterator<JsonElement>(
            new QueryDefinition("SELECT * FROM c"), requestOptions: new QueryRequestOptions { PartitionKey = new PartitionKey(userId) });
        var documents = new List<JsonElement>();
        while (iterator.HasMoreResults)
        {
            documents.AddRange(await iterator.ReadNextAsync());
        }

        return documents;
    }

    private async Task<JsonElement> PhotoDocumentAsync(string userId) =>
        Assert.Single(await DocumentsAsync(userId), d => d.TryGetProperty("docType", out var type) && type.GetString() == "photo");

    private async Task WriteAsync(JsonObject document, string userId)
    {
        using var content = new MemoryStream(Encoding.UTF8.GetBytes(document.ToJsonString()));
        using var response = await fixture.Container.UpsertItemStreamAsync(content, new PartitionKey(userId));
        response.EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task The_document_has_a_docType_a_hashed_id_and_the_picture_in_base64()
    {
        var photo = TestJpeg.Parse(TestJpeg.Canvas);
        var saved = await SaveAsync(await NewRecipeAsync("photo-doc"), photo);

        var document = await PhotoDocumentAsync(saved.Recipe.UserId);

        Assert.Matches("^photo-[0-9a-f]{64}$", document.GetProperty("id").GetString());
        Assert.Equal(
            (saved.Recipe.UserId, "r-1", photo.Hash),
            (document.GetProperty("userId").GetString(), document.GetProperty("recipeId").GetString(), document.GetProperty("hash").GetString()));
        Assert.Equal(photo.Bytes.ToArray(), document.GetProperty("data").GetBytesFromBase64());

        // No escaping: base64 has '+', which JSON writers may turn into six characters.
        Assert.Contains(Convert.ToBase64String(photo.Bytes.Span), document.GetRawText(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_picture_is_not_a_recipe_for_any_recipe_operation()
    {
        var saved = await SaveAsync(await NewRecipeAsync("photo-hidden"), TestJpeg.Photo());
        var userId = saved.Recipe.UserId;
        var id = (await PhotoDocumentAsync(userId)).GetProperty("id").GetString()!;

        Assert.Equal(["r-1"], (await _recipes.ListVersionedByUserAsync(userId, None)).Select(r => r.Recipe.Id));
        Assert.Equal(1, await _recipes.CountByUserAsync(userId, None));
        Assert.Null(await _recipes.GetForUpdateAsync(userId, id, None));
        Assert.False(await _recipes.DeleteAsync(userId, id, None));
        Assert.NotNull(await PhotoAsync(saved.Recipe));
    }

    [Fact]
    public async Task Fields_a_newer_version_wrote_in_the_recipe_survive_saving_and_removing()
    {
        var recipe = await NewRecipeAsync("photo-newer");
        var userId = recipe.Recipe.UserId;
        var document = JsonNode.Parse(Assert.Single(await DocumentsAsync(userId)).GetRawText())!.AsObject();
        document["fromNewerVersion"] = "kept";
        await WriteAsync(document, userId);

        Assert.Equal(RecipeResultStatus.Ok, (await Service.SaveAsync(userId, "r-1", TestJpeg.Photo(), None)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await Service.RemoveAsync(userId, "r-1", None)).Status);

        Assert.Equal("kept", Assert.Single(await DocumentsAsync(userId)).GetProperty("fromNewerVersion").GetString());
    }

    /// <summary>
    /// The batch itself is refused, not only the check before it: the recipe changes after the store
    /// has read it, so only the If-Match in the batch can notice.
    /// </summary>
    [Fact]
    public async Task Saves_at_once_leave_the_recipe_naming_the_picture_that_is_stored()
    {
        var recipe = await NewRecipeAsync("photo-race");
        var userId = recipe.Recipe.UserId;

        var outcomes = await Task.WhenAll(Enumerable.Range(1, 5).Select(
            i => Photos.TrySaveAsync(recipe.Recipe with { Photo = TestJpeg.Photo(i).Hash }, recipe.Version, TestJpeg.Photo(i), None)));

        var winner = Assert.Single(outcomes, o => o.Status == ReplaceStatus.Replaced);
        Assert.All(outcomes, o => Assert.True(o.Status is ReplaceStatus.Replaced or ReplaceStatus.Conflict));
        Assert.Equal(winner.Recipe!.Photo, (await ReadAsync(recipe.Recipe))!.Recipe.Photo);
        Assert.Equal(winner.Recipe.Photo, (await PhotoDocumentAsync(userId)).GetProperty("hash").GetString());
    }

    [Theory]
    [InlineData("delete")]
    [InlineData("reset")]
    [InlineData("my data")]
    public async Task A_recipe_that_goes_leaves_no_picture_document(string way)
    {
        var saved = await SaveAsync(await NewRecipeAsync("photo-goes", "seed-1"), TestJpeg.Photo());
        var userId = saved.Recipe.UserId;
        Assert.Equal(2, (await DocumentsAsync(userId)).Count);

        // As a request that got no further than the recipe left it.
        if (way == "delete")
        {
            await _recipes.DeleteAsync(userId, "seed-1", None);
        }

        await (way switch
        {
            "delete" => Removal.DeleteAsync(userId, "seed-1", None),
            "reset" => Removal.RestoreSamplesAsync(userId, SampleRestoreMode.Reset, None),
            _ => (Task)Removal.DeleteUserDataAsync(userId, UserDataParts.Recipes, None),
        });

        Assert.Empty(await Photos.ListAsync(userId, None));
        Assert.Null(await PhotoAsync(saved.Recipe));
        Assert.DoesNotContain(await DocumentsAsync(userId), d => d.TryGetProperty("photo", out var photo) && photo.ValueKind == JsonValueKind.String);
    }

    /// <summary>The store alone, without the clean-up after it: an app that stops there leaves nothing.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Deleting_a_recipe_takes_its_picture_in_the_same_step(bool conditional)
    {
        var saved = await SaveAsync(await NewRecipeAsync("photo-batch"), TestJpeg.Photo());
        var userId = saved.Recipe.UserId;

        Assert.Equal(DeleteStatus.Conflict, await _recipes.DeleteIfMatchAsync(userId, "r-1", "\"another version\"", None));
        Assert.Equal(2, (await DocumentsAsync(userId)).Count);

        Assert.True(conditional
            ? await _recipes.DeleteIfMatchAsync(userId, "r-1", saved.Version, None) == DeleteStatus.Deleted
            : await _recipes.DeleteAsync(userId, "r-1", None));
        Assert.Empty(await DocumentsAsync(userId));
        Assert.False(await _recipes.DeleteAsync(userId, "r-1", None));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_recipe_that_lost_its_picture_can_still_be_deleted(bool conditional)
    {
        var saved = await SaveAsync(await NewRecipeAsync("photo-lost"), TestJpeg.Photo());
        var userId = saved.Recipe.UserId;
        await Photos.DeleteAsync(userId, "r-1", (await PhotoAsync(saved.Recipe))!.Version, None);

        Assert.True(conditional
            ? await _recipes.DeleteIfMatchAsync(userId, "r-1", saved.Version, None) == DeleteStatus.Deleted
            : await _recipes.DeleteAsync(userId, "r-1", None));

        Assert.Empty(await DocumentsAsync(userId));
    }

    /// <summary>As an older version of the app left it, which deleted the recipe on its own.</summary>
    [Fact]
    public async Task Deleting_again_removes_a_picture_whose_recipe_is_already_gone()
    {
        var saved = await SaveAsync(await NewRecipeAsync("photo-orphan"), TestJpeg.Photo());
        var userId = saved.Recipe.UserId;
        using (var deleted = await fixture.Container.DeleteItemStreamAsync("r-1", new PartitionKey(userId)))
        {
            deleted.EnsureSuccessStatusCode();
        }

        Assert.NotNull(await PhotoAsync(saved.Recipe));

        Assert.False(await Removal.DeleteAsync(userId, "r-1", None));

        Assert.Empty(await DocumentsAsync(userId));
    }

    [Fact]
    public async Task A_recipe_too_large_with_its_new_field_is_refused_and_no_picture_is_saved()
    {
        var recipe = await NewRecipeAsync("photo-full");

        await Assert.ThrowsAsync<RecipeTooLargeException>(() => Photos.TrySaveAsync(
            recipe.Recipe with { Notes = new string('n', 3_000_000) }, recipe.Version, TestJpeg.Photo(), None));

        Assert.Equal(0, await Photos.CountAsync(recipe.Recipe.UserId, None));
        Assert.Equal(recipe.Version, (await ReadAsync(recipe.Recipe))!.Version);
    }
}
