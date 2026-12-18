using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Recipes in a Cosmos DB container partitioned by <c>/userId</c>. Every call names the partition,
/// so one user's request can never read or change another user's documents. Point reads and
/// deletes use the stream API, where "not found" is a status code rather than an exception;
/// any other failure status throws <see cref="CosmosException"/> for the global 500 handler.
/// </summary>
public sealed class CosmosRecipeRepository(Container container) : IRecipeRepository
{
    public string Backend => StorageBackends.Cosmos;

    public async Task<IReadOnlyList<Recipe>> ListByUserAsync(string userId, CancellationToken cancellationToken)
    {
        var query = new QueryDefinition("SELECT * FROM c WHERE c.userId = @userId ORDER BY c.updatedAt DESC")
            .WithParameter("@userId", userId);
        var options = new QueryRequestOptions { PartitionKey = new PartitionKey(userId) };

        var recipes = new List<Recipe>();
        using var iterator = container.GetItemQueryIterator<Recipe>(query, requestOptions: options);
        while (iterator.HasMoreResults)
        {
            var page = await iterator.ReadNextAsync(cancellationToken);
            recipes.AddRange(page);
        }

        return recipes;
    }

    public async Task<Recipe?> GetByIdAsync(string userId, string id, CancellationToken cancellationToken)
    {
        using var response = await container.ReadItemStreamAsync(id, new PartitionKey(userId), cancellationToken: cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        return await JsonSerializer.DeserializeAsync<Recipe>(response.Content, RecipeJson.Options, cancellationToken);
    }

    public async Task<Recipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken)
    {
        var response = await container.UpsertItemAsync(recipe, new PartitionKey(recipe.UserId), cancellationToken: cancellationToken);
        return response.Resource ?? recipe;
    }

    public async Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken)
    {
        using var response = await container.DeleteItemStreamAsync(id, new PartitionKey(userId), cancellationToken: cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return false;
        }

        response.EnsureSuccessStatusCode();
        return true;
    }
}
