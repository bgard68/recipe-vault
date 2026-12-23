using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The users' own pictures in the recipes container, one document for each in its owner's partition,
/// with a <c>docType</c> (recipes have none), so no recipe list reads one, and a reserved id
/// (<see cref="ReservedIds"/>), so no recipe route can touch one. Picture and recipe change in one
/// transactional batch with <c>If-Match</c> on the recipe: both or neither. A throttled or unavailable
/// store leaves as the Application's exception (<see cref="CosmosStoreFailures"/>).
/// </summary>
public sealed class CosmosRecipePhotoStore(Container container, TimeProvider? clock = null) : IRecipePhotoStore
{
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    /// <summary>Start of the id of every picture's document; no recipe id can start with it.</summary>
    public const string RecordIdPrefix = "photo-";

    public Task<StoredRecipePhoto?> GetAsync(string userId, string recipeId, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            using var response = await container.ReadItemStreamAsync(RecordId(recipeId), new PartitionKey(userId), cancellationToken: token);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return null;
            }

            response.EnsureSuccessStatusCode();
            var document = (await JsonSerializer.DeserializeAsync<StoredDocument<PhotoDocument>>(response.Content, RecipeJson.Options, token))?.Value
                ?? throw new InvalidDataException("Cosmos DB returned an empty photo document.");
            var etag = response.Headers.ETag ?? throw new InvalidDataException("Cosmos DB returned a photo without an ETag.");
            return new StoredRecipePhoto(document.Hash, document.Data, etag);
        }, _clock, cancellationToken);

    /// <summary>The time limit (<see cref="CosmosCallLimit"/>) is for each page, not for the whole list.</summary>
    public async Task<IReadOnlyList<RecipePhotoEntry>> ListAsync(string userId, CancellationToken cancellationToken)
    {
        // Both filtered paths are indexed (infra/cosmos-indexing-policy.json). Never the data itself.
        var query = new QueryDefinition("SELECT c.recipeId, c.hash, c._etag FROM c WHERE c.userId = @userId AND c.docType = @docType")
            .WithParameter("@userId", userId)
            .WithParameter("@docType", PhotoDocument.PhotoDocType);
        var entries = new List<RecipePhotoEntry>();
        await foreach (var entry in CosmosVersionedQuery.StreamAsync(container, query, userId, ReadEntry, _clock, cancellationToken))
        {
            entries.Add(entry);
        }

        return entries;
    }

    public async Task<int> CountAsync(string userId, CancellationToken cancellationToken)
    {
        var query = new QueryDefinition("SELECT VALUE COUNT(1) FROM c WHERE c.userId = @userId AND c.docType = @docType")
            .WithParameter("@userId", userId)
            .WithParameter("@docType", PhotoDocument.PhotoDocType);
        var options = new QueryRequestOptions { PartitionKey = new PartitionKey(userId) };
        var count = 0;
        using var iterator = container.GetItemQueryIterator<int>(query, requestOptions: options);
        while (iterator.HasMoreResults)
        {
            count += (await CosmosStoreFailures.GuardAsync(token => iterator.ReadNextAsync(token), _clock, cancellationToken)).Sum();
        }

        return count;
    }

    public Task<ReplaceOutcome> TrySaveAsync(Recipe recipe, string version, JpegPhoto photo, CancellationToken cancellationToken)
    {
        // Written whole: a new picture starts afresh, without what a newer version of the app kept
        // about the one it replaces.
        var document = JsonSerializer.SerializeToUtf8Bytes(
            new PhotoDocument(RecordId(recipe.Id), recipe.UserId, PhotoDocument.PhotoDocType, recipe.Id, photo.Hash, photo.Bytes.ToArray()),
            RecipeJson.Options);
        return CosmosStoreFailures.GuardAsync(
            token => ReplaceWithPhotoAsync(recipe, version, batch => batch.UpsertItemStream(new MemoryStream(document)), token),
            _clock,
            cancellationToken);
    }

    public Task<ReplaceOutcome> TryRemoveAsync(Recipe recipe, string version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(
            token => ReplaceWithPhotoAsync(recipe, version, batch => batch.DeleteItem(RecordId(recipe.Id)), token),
            _clock,
            cancellationToken);

    public Task DeleteAsync(string userId, string recipeId, string version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            var options = new ItemRequestOptions { IfMatchEtag = version };
            using var response = await container.DeleteItemStreamAsync(RecordId(recipeId), new PartitionKey(userId), options, token);
            if (response.StatusCode is not (HttpStatusCode.NotFound or HttpStatusCode.PreconditionFailed))
            {
                response.EnsureSuccessStatusCode();
            }
        }, _clock, cancellationToken);

    /// <summary>
    /// The picture's document id: a hash of the recipe id, because the recipe id comes from the
    /// request's path and may hold characters, or a length, that a document id cannot.
    /// </summary>
    internal static string RecordId(string recipeId) =>
        RecordIdPrefix + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(recipeId)));

    /// <summary>
    /// The recipe's replace and <paramref name="changePhoto"/> in one batch. The recipe is read again for
    /// the fields this version does not know, as <see cref="CosmosRecipeRepository.ReplaceAsync"/> does.
    /// </summary>
    private async Task<ReplaceOutcome> ReplaceWithPhotoAsync(
        Recipe recipe, string version, Action<TransactionalBatch>? changePhoto, CancellationToken cancellationToken)
    {
        if (await StoredCosmosRecipe.ReadAsync(container, recipe.UserId, recipe.Id, cancellationToken) is not { } stored)
        {
            return ReplaceOutcome.NotFound;
        }

        if (!string.Equals(stored.ETag, version, StringComparison.Ordinal))
        {
            return ReplaceOutcome.Conflict;
        }

        var batch = container.CreateTransactionalBatch(new PartitionKey(recipe.UserId)).ReplaceItemStream(
            recipe.Id,
            new MemoryStream(stored.ReplacementFor(recipe)),
            new TransactionalBatchItemRequestOptions { IfMatchEtag = version });
        changePhoto?.Invoke(batch);
        using var response = await batch.ExecuteAsync(cancellationToken);
        if (response.IsSuccessStatusCode)
        {
            return ReplaceOutcome.Replaced(
                recipe, response[0].ETag ?? throw new InvalidDataException("Cosmos DB replaced a recipe without returning an ETag."));
        }

        switch (response.StatusCode)
        {
            case HttpStatusCode.PreconditionFailed:
                return ReplaceOutcome.Conflict;
            case HttpStatusCode.NotFound when response.Count > 0 && response[0].StatusCode == HttpStatusCode.NotFound:
                return ReplaceOutcome.NotFound;
            case HttpStatusCode.NotFound when changePhoto is not null:
                // The recipe is there and its picture is not, so there is only the recipe to change.
                return await ReplaceWithPhotoAsync(recipe, version, changePhoto: null, cancellationToken);
            default:
                throw new CosmosBatchException(response.StatusCode, response.RetryAfter, response.ActivityId, "a recipe and its photo");
        }
    }

    /// <summary>
    /// One row of <see cref="ListAsync"/>. A picture that does not say whose it is could not be deleted,
    /// so it is an error rather than data left behind unnoticed; without a hash it matches no recipe.
    /// </summary>
    private static RecipePhotoEntry ReadEntry(JsonElement row) => new(
        Text(row, "recipeId") ?? throw new InvalidDataException("Cosmos DB returned a photo without a recipe id."),
        Text(row, "hash") ?? "",
        Text(row, "_etag") ?? throw new InvalidDataException("Cosmos DB returned a photo without an ETag."));

    private static string? Text(JsonElement row, string name) =>
        row.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}

/// <summary>A picture as stored, in its owner's partition. <see cref="Data"/> is base64 in the JSON.</summary>
internal sealed record PhotoDocument(
    string Id,
    string UserId,
    string DocType,
    string RecipeId,
    string Hash,
    byte[] Data) : IStoredBlank
{
    public const string PhotoDocType = "photo";

    /// <summary>The hash matches no recipe's, so a document without its fields is never shown.</summary>
    public static object Blank => new PhotoDocument(Id: "", UserId: "", DocType: "", RecipeId: "", Hash: "", Data: []);
}
