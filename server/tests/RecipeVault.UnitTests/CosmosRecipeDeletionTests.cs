using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Deleting a recipe in Cosmos DB takes its picture in the same step, with the SDK's own batch, over
/// documents in this process. CosmosRecipePhotoTests runs the same against the emulator.
/// </summary>
public sealed class CosmosRecipeDeletionTests : IDisposable
{
    private const string Me = "u";
    private const string Id = "r-1";
    private static readonly CancellationToken None = CancellationToken.None;
    private static readonly string PhotoId =
        CosmosRecipePhotoStore.RecordIdPrefix + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(Id)));

    private readonly InProcessCosmosDatabase _database = new();
    private readonly CosmosRecipeRepository _recipes;
    private readonly List<string> _requests = [];

    public CosmosRecipeDeletionTests()
    {
        _recipes = new CosmosRecipeRepository(_database.Container, TimeProvider.System);
        _database.BeforeAnswer = method =>
        {
            _requests.Add(method.Method);
            return Task.CompletedTask;
        };
    }

    public void Dispose() => _database.Dispose();

    private void PutRecipe(string? photo, string title = "Toast") => _database.Put(
        JsonSerializer.SerializeToNode(InMemoryRecipeRepository.Sample(Me, Id, title) with { Photo = photo }, RecipeJson.Options)!.AsObject());

    private void PutPhoto(string user = Me) => _database.Put(new JsonObject
    {
        ["id"] = PhotoId, ["userId"] = user, ["docType"] = "photo", ["recipeId"] = Id, ["hash"] = "h", ["data"] = "",
    });

    private bool HasRecipe => _database.Find(Me, Id) is not null;

    private bool HasPhoto => _database.Find(Me, PhotoId) is not null;

    private async Task<string> VersionAsync() => (await _recipes.GetForUpdateAsync(Me, Id, None))!.Version;

    private async Task<DeleteStatus> DeleteAsync(bool conditional) => conditional
        ? await _recipes.DeleteIfMatchAsync(Me, Id, await VersionAsync(), None)
        : await _recipes.DeleteAsync(Me, Id, None) ? DeleteStatus.Deleted : DeleteStatus.NotFound;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task The_picture_goes_with_the_recipe_and_another_users_stays(bool conditional)
    {
        PutRecipe(photo: "h");
        PutPhoto();
        PutPhoto("other");

        Assert.Equal(DeleteStatus.Deleted, await DeleteAsync(conditional));

        Assert.Equal((false, false), (HasRecipe, HasPhoto));
        Assert.NotNull(_database.Find("other", PhotoId));
    }

    [Fact]
    public async Task A_recipe_that_changed_keeps_its_picture()
    {
        PutRecipe(photo: "h");
        PutPhoto();
        var old = await VersionAsync();
        PutRecipe(photo: "h", title: "Bread");

        Assert.Equal(DeleteStatus.Conflict, await _recipes.DeleteIfMatchAsync(Me, Id, old, None));

        Assert.Equal((true, true), (HasRecipe, HasPhoto));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_recipe_without_its_picture_can_still_be_deleted(bool conditional)
    {
        PutRecipe(photo: "h");

        Assert.Equal(DeleteStatus.Deleted, await DeleteAsync(conditional));

        Assert.False(HasRecipe);
    }

    /// <summary>One small read more than the delete alone, and never a batch that has to fail first.</summary>
    [Fact]
    public async Task A_recipe_that_never_had_a_picture_costs_one_read_and_one_delete()
    {
        PutRecipe(photo: null);

        Assert.True(await _recipes.DeleteAsync(Me, Id, None));

        Assert.False(HasRecipe);
        Assert.Equal(["GET", "DELETE"], _requests);
    }

    [Fact]
    public async Task A_recipe_that_is_not_there_is_not_found_and_a_picture_of_that_id_is_left_to_the_clean_up()
    {
        PutPhoto();

        Assert.False(await _recipes.DeleteAsync(Me, Id, None));
        Assert.Equal(DeleteStatus.NotFound, await _recipes.DeleteIfMatchAsync(Me, Id, "\"1\"", None));

        Assert.True(HasPhoto);
    }

    /// <summary>Deleted by another request after the read: the batch fails, and so does the delete alone.</summary>
    [Fact]
    public async Task A_recipe_that_goes_between_the_read_and_the_batch_is_not_found()
    {
        PutRecipe(photo: "h");
        var other = false;
        _database.BeforeAnswer = async method =>
        {
            if (method == HttpMethod.Post && !other)
            {
                other = true;
                await _database.Container.DeleteItemStreamAsync(Id, new Microsoft.Azure.Cosmos.PartitionKey(Me));
            }
        };

        Assert.False(await _recipes.DeleteAsync(Me, Id, None));
        Assert.True(other);
    }

    [Fact]
    public async Task A_cancelled_delete_deletes_nothing()
    {
        PutRecipe(photo: "h");
        PutPhoto();
        using var request = new CancellationTokenSource();
        _database.BeforeAnswer = method => method == HttpMethod.Get ? request.CancelAsync() : Task.CompletedTask;

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => _recipes.DeleteAsync(Me, Id, request.Token));

        Assert.Equal((true, true), (HasRecipe, HasPhoto));
    }
}
