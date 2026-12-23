using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Shares in the recipes container. The owner's record is in the owner's partition; the lookup is in
/// a partition of its own, <c>share:</c> and the hash of the link's token. Both have a
/// <c>docType</c> (recipes do not), so no recipe list returns one, and an id starting with
/// <see cref="RecordIdPrefix"/> (<see cref="ReservedIds"/>), so no recipe route can touch one.
/// A pending lookup has a <c>ttl</c>, after which Cosmos DB deletes it; that needs TTL on for the
/// container, as for <see cref="CosmosIdempotencyStore"/>. A throttled or unavailable store leaves
/// as the Application's exception (<see cref="CosmosStoreFailures"/>). Cosmos DB's own errors can
/// name a document or partition, which holds the token's hash at most: the token never gets here.
/// </summary>
public sealed class CosmosRecipeShareStore(Container container, TimeProvider? clock = null) : IRecipeShareStore
{
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    /// <summary>Start of the id of every share document; no recipe id can start with it.</summary>
    public const string RecordIdPrefix = "share-";

    /// <summary>The one id used in every lookup partition. Not hex, so never a share record's id.</summary>
    public const string LookupId = RecordIdPrefix + "lookup";

    public Task<VersionedRecipeShare?> GetAsync(string userId, string recipeId, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            using var response = await container.ReadItemStreamAsync(RecordId(recipeId), new PartitionKey(userId), cancellationToken: token);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return null;
            }

            response.EnsureSuccessStatusCode();
            var document = (await JsonSerializer.DeserializeAsync<StoredDocument<ShareDocument>>(response.Content, RecipeJson.Options, token))?.Value
                ?? throw new InvalidDataException("Cosmos DB returned an empty share record.");
            var etag = response.Headers.ETag ?? throw new InvalidDataException("Cosmos DB returned a share record without an ETag.");
            return new VersionedRecipeShare(
                new RecipeShare(document.UserId, document.RecipeId, document.TokenHash, document.RecipeCreatedAt), etag);
        }, _clock, cancellationToken);

    public Task<bool> TrySaveAsync(RecipeShare share, string? version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            // Written whole: a new link starts afresh, without what a newer version of the app kept
            // about the link it replaces.
            var id = RecordId(share.RecipeId);
            var partition = new PartitionKey(share.UserId);
            using var body = Serialize(new ShareDocument(
                id, share.UserId, ShareDocument.ShareDocType, share.RecipeId, share.TokenHash, share.RecipeCreatedAt));
            using var response = version is null
                ? await container.CreateItemStreamAsync(body, partition, cancellationToken: token)
                : await container.ReplaceItemStreamAsync(
                    body, id, partition, new ItemRequestOptions { IfMatchEtag = version }, token);

            // Created (409), changed (412) or deleted (404) meanwhile: another request was first.
            if (response.StatusCode is HttpStatusCode.Conflict or HttpStatusCode.PreconditionFailed or HttpStatusCode.NotFound)
            {
                return false;
            }

            response.EnsureSuccessStatusCode();
            return true;
        }, _clock, cancellationToken);

    public Task<bool> TryDeleteAsync(string userId, string recipeId, string version, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            var options = new ItemRequestOptions { IfMatchEtag = version };
            using var response = await container.DeleteItemStreamAsync(RecordId(recipeId), new PartitionKey(userId), options, token);
            if (response.StatusCode == HttpStatusCode.PreconditionFailed)
            {
                return false;
            }

            EnsureDoneOrGone(response);
            return true;
        }, _clock, cancellationToken);

    /// <summary>The time limit (<see cref="CosmosCallLimit"/>) is for each page, not for the whole list.</summary>
    public async Task<IReadOnlyList<string>> ListRecipeIdsAsync(string userId, CancellationToken cancellationToken)
    {
        // Both filtered paths are indexed (infra/cosmos-indexing-policy.json).
        var query = new QueryDefinition("SELECT VALUE c.recipeId FROM c WHERE c.userId = @userId AND c.docType = @docType")
            .WithParameter("@userId", userId)
            .WithParameter("@docType", ShareDocument.ShareDocType);
        var options = new QueryRequestOptions { PartitionKey = new PartitionKey(userId) };
        var ids = new List<string>();
        using var iterator = container.GetItemQueryIterator<string>(query, requestOptions: options);
        while (iterator.HasMoreResults)
        {
            ids.AddRange(await CosmosStoreFailures.GuardAsync(token => iterator.ReadNextAsync(token), _clock, cancellationToken));
        }

        return ids;
    }

    public Task AddPendingLookupAsync(ShareLookup lookup, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            using var body = Serialize(LookupDocument.From(lookup, (int)IRecipeShareStore.PendingLifetime.TotalSeconds));
            using var response = await container.CreateItemStreamAsync(body, new PartitionKey(lookup.Partition), cancellationToken: token);

            // 409: the SDK sent the create again after its first answer was lost. The partition is
            // named after a fresh 256-bit random token, so what is there is this same lookup.
            if (response.StatusCode != HttpStatusCode.Conflict)
            {
                response.EnsureSuccessStatusCode();
            }
        }, _clock, cancellationToken);

    public Task<bool> ConfirmLookupAsync(ShareLookup lookup, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            // Without a ttl of its own the item no longer expires (the container's default is -1).
            using var body = Serialize(LookupDocument.From(lookup, ttl: null));
            using var response = await container.ReplaceItemStreamAsync(
                body, LookupId, new PartitionKey(lookup.Partition), cancellationToken: token);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return false;
            }

            response.EnsureSuccessStatusCode();
            return true;
        }, _clock, cancellationToken);

    public Task<ShareLookup?> GetLookupAsync(string tokenHash, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            using var response = await container.ReadItemStreamAsync(
                LookupId, new PartitionKey(ShareLookup.PartitionFor(tokenHash)), cancellationToken: token);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return null;
            }

            response.EnsureSuccessStatusCode();
            var document = (await JsonSerializer.DeserializeAsync<StoredDocument<LookupDocument>>(response.Content, RecipeJson.Options, token))?.Value
                ?? throw new InvalidDataException("Cosmos DB returned an empty share lookup.");
            return new ShareLookup(tokenHash, document.OwnerId, document.RecipeId);
        }, _clock, cancellationToken);

    public Task DeleteLookupAsync(string tokenHash, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            using var response = await container.DeleteItemStreamAsync(
                LookupId, new PartitionKey(ShareLookup.PartitionFor(tokenHash)), cancellationToken: token);
            EnsureDoneOrGone(response);
        }, _clock, cancellationToken);

    /// <summary>
    /// The share record's id: a hash of the recipe id, because the recipe id comes from the request's
    /// path and may hold characters, or a length, that a document id cannot.
    /// </summary>
    internal static string RecordId(string recipeId) =>
        RecordIdPrefix + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(recipeId)));

    private static void EnsureDoneOrGone(ResponseMessage response)
    {
        if (response.StatusCode != HttpStatusCode.NotFound)
        {
            response.EnsureSuccessStatusCode();
        }
    }

    private static MemoryStream Serialize<T>(T document) => new(JsonSerializer.SerializeToUtf8Bytes(document, RecipeJson.Options));
}

/// <summary>The owner's share record as stored, in the owner's partition.</summary>
internal sealed record ShareDocument(
    string Id,
    string UserId,
    string DocType,
    string RecipeId,
    string TokenHash,
    string RecipeCreatedAt) : IStoredBlank
{
    public const string ShareDocType = "share";

    /// <summary>Matches no link and no recipe, so a record without its field opens nothing.</summary>
    public static object Blank => new ShareDocument(Id: "", UserId: "", DocType: "", RecipeId: "", TokenHash: "", RecipeCreatedAt: "");
}

/// <summary>
/// A lookup as stored. <see cref="UserId"/> is the container's partition key, so here it holds the
/// lookup's partition and the user is in <see cref="OwnerId"/>. <see cref="Ttl"/> only while pending.
/// </summary>
internal sealed record LookupDocument(string Id, string UserId, string DocType, string OwnerId, string RecipeId, int? Ttl) : IStoredBlank
{
    public const string LookupDocType = "share-lookup";

    /// <summary>Names no user and no recipe, so a lookup without its field opens nothing.</summary>
    public static object Blank => new LookupDocument(Id: "", UserId: "", DocType: "", OwnerId: "", RecipeId: "", Ttl: null);

    public static LookupDocument From(ShareLookup lookup, int? ttl) =>
        new(CosmosRecipeShareStore.LookupId, lookup.Partition, LookupDocType, lookup.UserId, lookup.RecipeId, ttl);
}
