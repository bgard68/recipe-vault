using System.Net;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// "Delete all my data" in Cosmos DB: reads the ids of the user's recipes (or Idempotency-Key
/// records) in the user's partition, then deletes them one at a time. Cosmos DB's "delete all
/// items by partition key" is a preview feature, so it is not used. One at a time keeps the
/// request rate to what one partition's point deletes cost, so a large account does not take the
/// free tier's whole throughput in a burst; a delete that is still throttled after the SDK's retry
/// stops the call with a 429 (as <see cref="RecipeStoreException"/>) and a repeat carries on.
/// The time limit (<see cref="CosmosCallLimit"/>) is for each page of ids and each delete, so a large
/// account is not cut off while the database answers.
/// A document already gone (404: deleted meanwhile, or a key record that expired) is not an
/// error and is not counted. The samples marker is neither a recipe nor a key record and stays.
/// </summary>
public sealed class CosmosUserDataEraser(Container container, TimeProvider? clock = null) : IRecipeEraser, IIdempotencyEraser
{
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    public async Task<int> DeleteAllRecipesAsync(string userId, CancellationToken cancellationToken)
    {
        // Recipes have no docType; every other kind of document does.
        var query = new QueryDefinition("SELECT VALUE c.id FROM c WHERE c.userId = @userId AND NOT IS_DEFINED(c.docType)")
            .WithParameter("@userId", userId);
        var ids = await IdsAsync(query, userId, cancellationToken);
        return await DeleteEachAsync(userId, ids.Where(id => !ReservedIds.IsReserved(id)), cancellationToken);
    }

    public async Task<int> DeleteAllRecordsAsync(string userId, CancellationToken cancellationToken)
    {
        var query = new QueryDefinition("SELECT VALUE c.id FROM c WHERE c.userId = @userId AND c.docType = @docType")
            .WithParameter("@userId", userId)
            .WithParameter("@docType", IdempotencyDocument.IdempotencyDocType);
        var ids = await IdsAsync(query, userId, cancellationToken);

        // Key records only, by their id form too: this must never delete a recipe.
        return await DeleteEachAsync(
            userId,
            ids.Where(id => id.StartsWith(IdempotencyKey.RecordIdPrefix, StringComparison.Ordinal)),
            cancellationToken);
    }

    /// <summary>
    /// Every id the query finds in the user's partition, read in full before anything is deleted,
    /// so the deletes do not run under an open query. At most the per-user cap of recipes, or the
    /// user's live key records: a list of short strings.
    /// </summary>
    private async Task<List<string>> IdsAsync(QueryDefinition query, string userId, CancellationToken cancellationToken)
    {
        var options = new QueryRequestOptions { PartitionKey = new PartitionKey(userId), MaxItemCount = 500 };
        var ids = new List<string>();
        using var iterator = container.GetItemQueryIterator<string>(query, requestOptions: options);
        while (iterator.HasMoreResults)
        {
            ids.AddRange(await CosmosStoreFailures.GuardAsync(token => iterator.ReadNextAsync(token), _clock, cancellationToken));
        }

        return ids;
    }

    private async Task<int> DeleteEachAsync(string userId, IEnumerable<string> ids, CancellationToken cancellationToken)
    {
        var deleted = 0;
        foreach (var id in ids)
        {
            deleted += await CosmosStoreFailures.GuardAsync(token => DeleteOneAsync(userId, id, token), _clock, cancellationToken) ? 1 : 0;
        }

        return deleted;
    }

    /// <summary>False when it was already gone.</summary>
    private async Task<bool> DeleteOneAsync(string userId, string id, CancellationToken cancellationToken)
    {
        using var response = await container.DeleteItemStreamAsync(id, new PartitionKey(userId), cancellationToken: cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return false;
        }

        // Throws CosmosException with the status, so a throttled delete is a 429, not a 500.
        response.EnsureSuccessStatusCode();
        return true;
    }
}
