using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// A recipe document as read for a change, with its ETag. Both stores that replace a recipe go
/// through this, so neither can lose the fields this version does not know:
/// <see cref="CosmosRecipeRepository"/> and, for a recipe with its picture, <see cref="CosmosRecipePhotoStore"/>.
/// </summary>
internal sealed record StoredCosmosRecipe(StoredDocument<Recipe> Document, string ETag)
{
    /// <summary>Null when the user has no recipe with that id.</summary>
    public static async Task<StoredCosmosRecipe?> ReadAsync(
        Container container, string userId, string id, CancellationToken cancellationToken)
    {
        if (ReservedIds.IsReserved(id))
        {
            return null;
        }

        using var response = await container.ReadItemStreamAsync(id, new PartitionKey(userId), cancellationToken: cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        var recipe = await JsonSerializer.DeserializeAsync<StoredDocument<Recipe>>(response.Content, RecipeJson.Options, cancellationToken)
            ?? throw new InvalidDataException("Cosmos DB returned an empty recipe document.");
        var etag = response.Headers.ETag
            ?? throw new InvalidDataException("Cosmos DB returned a recipe without an ETag.");
        return new StoredCosmosRecipe(recipe, etag);
    }

    /// <summary>
    /// The document to store in its place: <paramref name="recipe"/>, with the unknown fields of this one.
    /// Throws <see cref="RecipeTooLargeException"/> when it would not fit.
    /// </summary>
    public byte[] ReplacementFor(Recipe recipe)
    {
        var json = JsonSerializer.SerializeToUtf8Bytes(Document.WithValue(recipe), RecipeJson.Options);
        RecipeBatchLimit.EnsureRecipeFits(json.Length);
        return json;
    }
}
