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
/// Updates replace with <c>If-Match</c> on the ETag that was read (412 means someone else changed
/// it); imports are one transactional batch in the user's partition.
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

    public async Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken)
    {
        using var response = await container.ReadItemStreamAsync(id, new PartitionKey(userId), cancellationToken: cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        var recipe = await JsonSerializer.DeserializeAsync<Recipe>(response.Content, RecipeJson.Options, cancellationToken)
            ?? throw new InvalidDataException("Cosmos DB returned an empty recipe document.");
        var etag = response.Headers.ETag
            ?? throw new InvalidDataException("Cosmos DB returned a recipe without an ETag.");
        return new VersionedRecipe(recipe, etag);
    }

    public async Task<Recipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken)
    {
        var response = await container.UpsertItemAsync(recipe, new PartitionKey(recipe.UserId), cancellationToken: cancellationToken);
        return response.Resource ?? recipe;
    }

    public async Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, CancellationToken cancellationToken)
    {
        using var body = new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(recipe, RecipeJson.Options));
        var options = new ItemRequestOptions { IfMatchEtag = version };
        using var response = await container.ReplaceItemStreamAsync(
            body, recipe.Id, new PartitionKey(recipe.UserId), options, cancellationToken);
        if (response.StatusCode == HttpStatusCode.PreconditionFailed)
        {
            return ReplaceOutcome.Conflict;
        }

        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return ReplaceOutcome.NotFound;
        }

        response.EnsureSuccessStatusCode();
        return ReplaceOutcome.Replaced(recipe);
    }

    public async Task<IReadOnlyList<Recipe>> AddRangeAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken)
    {
        if (recipes.Count == 0)
        {
            return recipes;
        }

        // One transactional batch per partition (the user): Cosmos commits every create or none.
        // A batch holds at most 100 operations and 2 MB; an import is capped at 100 recipes and a
        // 1 MiB request body.
        var batch = container.CreateTransactionalBatch(new PartitionKey(userId));
        foreach (var recipe in recipes)
        {
            if (recipe.UserId != userId)
            {
                throw new ArgumentException("Every recipe in the batch must belong to the given user.", nameof(recipes));
            }

            batch.CreateItem(recipe);
        }

        using var response = await batch.ExecuteAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            // Status and activity id only: the error text can quote the documents, i.e. user content.
            throw new InvalidOperationException(
                $"Cosmos DB rejected the batch of {recipes.Count} new recipes with status {(int)response.StatusCode} " +
                $"({response.StatusCode}); nothing was saved. Activity id: {response.ActivityId}.");
        }

        return recipes;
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
