using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Publishing;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// The public recipes against a real Cosmos DB (the emulator): <see cref="PublicationStoreContract"/>, the
/// two documents as stored, one that lost its picture, and that an account that has its samples is not
/// asked to load them.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosPublicationTests(CosmosEmulatorFixture fixture) : PublicationStoreContract
{
    private static readonly PartitionKey Partition = new("public:recipes");

    protected override IPublicationStore Store { get; } = new CosmosPublicationStore(fixture.Container);

    /// <summary>The documents of the public partition whose id starts like the given one.</summary>
    private async Task<List<JsonElement>> DocumentsAsync(string idStart)
    {
        using var iterator = fixture.Container.GetItemQueryIterator<JsonElement>(
            new QueryDefinition("SELECT * FROM c"), requestOptions: new QueryRequestOptions { PartitionKey = Partition });
        var documents = new List<JsonElement>();
        while (iterator.HasMoreResults)
        {
            documents.AddRange(await iterator.ReadNextAsync());
        }

        return documents.Where(d => d.GetProperty("id").GetString()!.StartsWith(idStart, StringComparison.Ordinal)).ToList();
    }

    private async Task<string> IdOfAsync(string ownerId) =>
        Assert.Single(await DocumentsAsync("publication-"), d => d.TryGetProperty("ownerId", out var owner) && owner.GetString() == ownerId)
            .GetProperty("id").GetString()!;

    [Fact]
    public async Task The_content_and_the_picture_are_two_documents_with_hashed_ids()
    {
        var saved = await SaveNewAsync(Make(NewOwner("pub-doc"), photo: Photo(1)), Photo(1));

        var id = await IdOfAsync(saved.Publication.OwnerId);
        var documents = await DocumentsAsync(id);

        Assert.Matches("^publication-[0-9a-f]{64}$", id);
        Assert.Equal([id, id + "-photo"], documents.Select(d => d.GetProperty("id").GetString()).Order(StringComparer.Ordinal));
        Assert.Equal(["publication", "publication-photo"], documents.Select(d => d.GetProperty("docType").GetString()).Order(StringComparer.Ordinal));

        // The picture's own document names nobody.
        var picture = documents.Single(d => d.GetProperty("docType").GetString() == "publication-photo");
        Assert.DoesNotContain(saved.Publication.OwnerId, picture.GetRawText(), StringComparison.Ordinal);
        Assert.Equal(Photo(1).Jpeg.ToArray(), picture.GetProperty("data").GetBytesFromBase64());
    }

    /// <summary>A batch fails as a whole when one of its deletes finds nothing.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task One_that_lost_its_picture_can_still_be_updated_and_deleted(bool delete)
    {
        var saved = await SaveNewAsync(Make(NewOwner("pub-lost"), photo: Photo(1)), Photo(1));
        var id = await IdOfAsync(saved.Publication.OwnerId);
        using (var deleted = await fixture.Container.DeleteItemStreamAsync(id + "-photo", Partition))
        {
            deleted.EnsureSuccessStatusCode();
        }

        var without = saved.Publication with { Content = saved.Publication.Content with { Photo = null } };
        Assert.True(delete ? await Store.TryDeleteAsync(saved, None) : await Store.TrySaveAsync(without, saved, photo: null, None));

        Assert.Equal(delete ? 0 : 1, (await DocumentsAsync(id)).Count);
    }

    /// <summary>Through the wrapper the app uses, whose default would load them on every list.</summary>
    [Fact]
    public async Task Samples_are_loaded_only_while_the_account_has_not_had_them()
    {
        var repository = new CosmosFailureTranslatingRecipeRepository(fixture.Repository());
        var userId = TestRecipes.NewUserId("pub-seed");
        var loads = 0;
        Task<IReadOnlyList<Recipe>> LoadAsync(CancellationToken cancellationToken)
        {
            loads++;
            return loads == 1
                ? throw new IOException("The public recipes cannot be read.")
                : Task.FromResult<IReadOnlyList<Recipe>>([TestRecipes.Make(userId, PublicRecipe.NewId())]);
        }

        await Assert.ThrowsAsync<IOException>(() => repository.SeedSamplesOnceAsync(userId, LoadAsync, None));
        Assert.Equal(0, await repository.CountByUserAsync(userId, None));

        Assert.True(await repository.SeedSamplesOnceAsync(userId, LoadAsync, None));
        Assert.False(await repository.SeedSamplesOnceAsync(userId, LoadAsync, None));

        Assert.Equal((2, 1), (loads, await repository.CountByUserAsync(userId, None)));
    }
}
