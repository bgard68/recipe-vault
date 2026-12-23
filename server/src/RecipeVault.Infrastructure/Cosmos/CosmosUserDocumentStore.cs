using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The per-user documents (meal plan, shopping list) in the recipes container, each in its user's
/// partition under a fixed id per kind. A document has a <c>docType</c> (recipes do not), so no
/// recipe query returns one, and a reserved id (<see cref="ReservedIds"/>), so no recipe route can
/// touch one. The version is the document's <c>_etag</c>. Creating at a fixed id lets exactly one
/// of two first saves win. A replace keeps the fields only a newer version of the app knows
/// (<see cref="StoredDocument{T}"/>). A throttled or unavailable Cosmos DB leaves here as the
/// Application's store exception (<see cref="CosmosStoreFailures"/>).
/// </summary>
public sealed class CosmosUserDocumentStore(Container container, TimeProvider? clock = null) : IUserDocumentStore
{
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    public Task<VersionedUserDocument<T>?> GetAsync<T>(string userId, string kind, CancellationToken cancellationToken)
        where T : class =>
        CosmosStoreFailures.GuardAsync<VersionedUserDocument<T>?>(async token =>
            await ReadStoredAsync<T>(userId, kind, token) is { } stored
                ? new VersionedUserDocument<T>(stored.Record.Value.Content, stored.ETag)
                : null, _clock, cancellationToken);

    public Task<string?> TryCreateAsync<T>(string userId, string kind, T document, CancellationToken cancellationToken)
        where T : class =>
        CosmosStoreFailures.GuardAsync<string?>(async token =>
        {
            using var body = Serialize(new StoredDocument<UserDocumentRecord<T>>(Record(userId, kind, document)));
            using var response = await container.CreateItemStreamAsync(body, new PartitionKey(userId), cancellationToken: token);
            if (response.StatusCode == HttpStatusCode.Conflict)
            {
                return null;
            }

            response.EnsureSuccessStatusCode();
            return ETag(response);
        }, _clock, cancellationToken);

    public Task<string?> TryReplaceAsync<T>(string userId, string kind, T document, string version, CancellationToken cancellationToken)
        where T : class =>
        CosmosStoreFailures.GuardAsync<string?>(async token =>
        {
            if (await ReadStoredAsync<T>(userId, kind, token) is not { } stored
                || !string.Equals(stored.ETag, version, StringComparison.Ordinal))
            {
                return null;
            }

            using var body = Serialize(stored.Record.WithValue(Record(userId, kind, document)));
            var options = new ItemRequestOptions { IfMatchEtag = version };
            using var response = await container.ReplaceItemStreamAsync(
                body, UserDocumentRecord.IdFor(kind), new PartitionKey(userId), options, token);
            if (response.StatusCode is HttpStatusCode.PreconditionFailed or HttpStatusCode.NotFound)
            {
                return null;
            }

            response.EnsureSuccessStatusCode();
            return ETag(response);
        }, _clock, cancellationToken);

    public Task DeleteAsync(string userId, string kind, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            using var response = await container.DeleteItemStreamAsync(
                UserDocumentRecord.IdFor(kind), new PartitionKey(userId), cancellationToken: token);
            if (response.StatusCode != HttpStatusCode.NotFound)
            {
                response.EnsureSuccessStatusCode();
            }
        }, _clock, cancellationToken);

    private async Task<(StoredDocument<UserDocumentRecord<T>> Record, string ETag)?> ReadStoredAsync<T>(
        string userId,
        string kind,
        CancellationToken cancellationToken)
        where T : class
    {
        using var response = await container.ReadItemStreamAsync(
            UserDocumentRecord.IdFor(kind), new PartitionKey(userId), cancellationToken: cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        var record = await JsonSerializer.DeserializeAsync<StoredDocument<UserDocumentRecord<T>>>(
            response.Content, RecipeJson.Options, cancellationToken);
        return record?.Value.Content is null
            ? throw new InvalidDataException("Cosmos DB returned a user document without content.")
            : (record, ETag(response));
    }

    private static UserDocumentRecord<T> Record<T>(string userId, string kind, T document)
        where T : class =>
        new(UserDocumentRecord.IdFor(kind), userId, UserDocumentRecord.UserDocumentDocType, document);

    private static MemoryStream Serialize<T>(StoredDocument<T> document)
        where T : class =>
        new(JsonSerializer.SerializeToUtf8Bytes(document, RecipeJson.Options));

    private static string ETag(ResponseMessage response) =>
        response.Headers.ETag ?? throw new InvalidDataException("Cosmos DB returned a user document without an ETag.");
}

/// <summary>A per-user document as stored in Cosmos DB: the user's own content sits under <c>content</c>.</summary>
internal sealed record UserDocumentRecord<T>(string Id, string UserId, string DocType, T Content)
    where T : class;

/// <summary>The ids and the <c>docType</c> of the per-user documents.</summary>
internal static class UserDocumentRecord
{
    /// <summary>Starts every document's id. No recipe id does: those are GUIDs or "seed-..." sample ids.</summary>
    public const string IdPrefix = "userdoc-";

    public const string UserDocumentDocType = "user-document";

    public static string IdFor(string kind) => IdPrefix + kind;

    /// <summary>True for any document's id, which no recipe operation may touch.</summary>
    public static bool IsReserved(string id) => id.StartsWith(IdPrefix, StringComparison.Ordinal);
}
