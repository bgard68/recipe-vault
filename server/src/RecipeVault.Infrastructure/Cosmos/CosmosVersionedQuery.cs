using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Runs a recipe query in one user's partition and returns each recipe with its version: the
/// document's <c>_etag</c>, which is the same value Cosmos DB sends as the ETag header of a point
/// read of that document (what <see cref="CosmosRecipeRepository.GetForUpdateAsync"/> returns).
/// Read through the stream API, because the typed query would drop the system properties.
/// </summary>
internal static class CosmosVersionedQuery
{
    private const string ETagProperty = "_etag";

    public static async Task<List<VersionedRecipe>> RunAsync(
        Container container,
        QueryDefinition query,
        string userId,
        CancellationToken cancellationToken)
    {
        var recipes = new List<VersionedRecipe>();
        await foreach (var recipe in StreamAsync(container, query, userId, cancellationToken))
        {
            recipes.Add(recipe);
        }

        return recipes;
    }

    /// <summary>As <see cref="RunAsync"/>, reading the next page only when the caller gets to it.</summary>
    public static async IAsyncEnumerable<VersionedRecipe> StreamAsync(
        Container container,
        QueryDefinition query,
        string userId,
        [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        var options = new QueryRequestOptions { PartitionKey = new PartitionKey(userId) };
        using var iterator = container.GetItemQueryStreamIterator(query, requestOptions: options);
        while (iterator.HasMoreResults)
        {
            using var response = await iterator.ReadNextAsync(cancellationToken);

            // Throws CosmosException with the status, so a throttled (429) or unavailable (503)
            // query is reported as such, as the typed iterator did.
            response.EnsureSuccessStatusCode();
            using var page = await JsonDocument.ParseAsync(response.Content, cancellationToken: cancellationToken);
            foreach (var document in page.RootElement.GetProperty("Documents").EnumerateArray())
            {
                yield return Read(document);
            }
        }
    }

    /// <summary>One recipe document of a stream query's page, with its <c>_etag</c> as the version.</summary>
    internal static VersionedRecipe Read(JsonElement document)
    {
        var recipe = document.Deserialize<Recipe>(RecipeJson.Options)
            ?? throw new InvalidDataException("Cosmos DB returned an empty recipe document.");
        var etag = document.TryGetProperty(ETagProperty, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()!
            : throw new InvalidDataException("Cosmos DB returned a recipe without an ETag.");
        return new VersionedRecipe(recipe, etag);
    }
}
