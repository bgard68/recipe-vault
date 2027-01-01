using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Deleted recipes in the recipes container, in their owner's partition. Each is a small header, the
/// recipe's document as it was, and its picture, as separate documents, so that the list and the eviction
/// after a delete read headers only. All have a <c>docType</c> (recipes have none), so no recipe query
/// finds one, a reserved id (<see cref="ReservedIds"/>), so no recipe route can touch one, and a
/// <c>ttl</c>, so they leave by themselves.
/// <para>
/// A delete and a restore are one transactional batch each: all or nothing. Every round trip is guarded
/// on its own (<see cref="CosmosStoreFailures"/>), and its failure leaves as the Application's exception.
/// </para>
/// </summary>
public sealed class CosmosDeletedRecipeStore(Container container, TimeProvider? clock = null) : IDeletedRecipeStore
{
    /// <summary>How often an unconditional delete reads again when the recipe changed after the read.</summary>
    private const int MaxMoveAttempts = 3;

    /// <summary>
    /// Most bytes of documents sent in one delete. Cosmos DB refuses a batch over 2 MB. The largest recipe
    /// the app saves (<see cref="RecipeBatchLimit.MaxBatchBytes"/>) with the largest picture stays under this.
    /// </summary>
    private const int MaxDocumentBytes = 2_000_000;

    private const int HashLength = 64;
    private const string BodySuffix = "-body";
    private const string PhotoSuffix = "-photo";

    /// <summary>What Cosmos DB adds to every document it returns: never stored again.</summary>
    private static readonly string[] SystemProperties = ["_rid", "_self", "_etag", "_attachments", "_ts"];

    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    private readonly CosmosDeletedRecipeEraser _eraser = new(container, clock ?? TimeProvider.System);

    public async Task<MoveOutcome> MoveAsync(
        string userId, string recipeId, string? version, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (ReservedIds.IsReserved(recipeId))
        {
            return new MoveOutcome(MoveStatus.NotFound);
        }

        var photoIsGone = false;
        for (var attempt = 0; attempt < MaxMoveAttempts; attempt++)
        {
            if (await ReadAsync(userId, recipeId, cancellationToken) is not { } recipe)
            {
                return new MoveOutcome(MoveStatus.NotFound);
            }

            if (version is not null && !string.Equals(version, recipe.ETag, StringComparison.Ordinal))
            {
                return new MoveOutcome(MoveStatus.Conflict);
            }

            var photo = photoIsGone || Text(recipe.Document, "photo") is null
                ? null
                : await ReadPhotoAsync<PhotoDocument>(userId, CosmosRecipePhotoStore.RecordId(recipeId), cancellationToken);
            var deletedId = DeletedIdOf(recipeId, recipe.ETag);
            switch (await MoveInOneStepAsync(userId, recipeId, deletedId, recipe, photo, now, cancellationToken))
            {
                case MoveStep.Done:
                    return new MoveOutcome(MoveStatus.Moved, deletedId);
                case MoveStep.RecipeIsGone:
                    return new MoveOutcome(MoveStatus.NotFound);
                case MoveStep.RecipeChanged when version is not null:
                    return new MoveOutcome(MoveStatus.Conflict);
                case MoveStep.PhotoIsGone:
                    photoIsGone = true;
                    break;
                default:
                    // Changed after the read, and the caller deletes whatever is stored: read it again.
                    photoIsGone = false;
                    break;
            }
        }

        throw new RecipeStoreException(
            RecipeStoreFailureKind.Unavailable,
            retryAfter: null,
            activityId: null,
            new InvalidOperationException($"The recipe changed during each of {MaxMoveAttempts} attempts to delete it."));
    }

    public async Task<IReadOnlyList<DeletedRecipe>> ListAsync(string userId, CancellationToken cancellationToken)
    {
        // Both filtered paths are indexed (infra/cosmos-indexing-policy.json). Sorted here: deletedAt is not.
        var query = new QueryDefinition(
                "SELECT c.id, c.recipeId, c.title, c.deletedAt, c.bytes FROM c WHERE c.userId = @userId AND c.docType = @docType")
            .WithParameter("@userId", userId)
            .WithParameter("@docType", DeletedDocTypes.Header);
        var headers = new List<DeletedRecipe>();
        await foreach (var header in CosmosVersionedQuery.StreamAsync(
            container, query, userId, StoredDocument<DeletedHeaderDocument>.Read, _clock, cancellationToken))
        {
            headers.Add(EntryOf(header.Value));
        }

        return headers
            .OrderByDescending(h => h.DeletedAt, StringComparer.Ordinal)
            .ThenBy(h => h.Id, StringComparer.Ordinal)
            .ToList();
    }

    public async Task<DeletedRecipeFound?> FindAsync(string userId, string deletedId, CancellationToken cancellationToken)
    {
        // Twice: a restore that runs between the two reads takes the body away and leaves its marker.
        for (var attempt = 0; attempt < 2; attempt++)
        {
            if (await ReadHeaderAsync(userId, deletedId, cancellationToken) is not { } stored)
            {
                return null;
            }

            if (stored.Marker is { } marker)
            {
                return new DeletedRecipeFound(null, null, new RestoredRecipe(marker.RecipeId, marker.NewId), stored.ETag);
            }

            if (await ReadBodyAsync(userId, deletedId, cancellationToken) is { } body)
            {
                var recipe = StoredDocument<Recipe>.Read(body).Value;
                return new DeletedRecipeFound(
                    EntryOf(stored.Header!), new DeletedRecipeContent(recipe, stored.Header!.PhotoHash is not null), null, stored.ETag);
            }
        }

        // A header alone, whose body has expired or was deleted just before it: nothing to bring back.
        return null;
    }

    public async Task<RestoreOutcome> TryRestoreAsync(
        string userId, string deletedId, DeletedRecipeFound found, string asId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(found);
        if (ReservedIds.IsReserved(asId))
        {
            throw new ArgumentException("That recipe id is reserved.", nameof(asId));
        }

        // The body again, as it is stored: what was found holds only the fields this version knows.
        if (found.Entry is not { } entry || found.Content is not { } content
            || await ReadBodyAsync(userId, deletedId, cancellationToken) is not { } body)
        {
            return new RestoreOutcome(RestoreStatus.Changed);
        }

        var photo = content.HasPhoto
            ? await ReadPhotoAsync<DeletedPhotoDocument>(userId, deletedId + PhotoSuffix, cancellationToken)
            : null;
        var document = JsonObject.Create(body)!;
        document["id"] = asId;
        var recipe = StoredDocument<Recipe>.Read(JsonSerializer.SerializeToElement(document));
        var marker = new DeletedMarkerDocument(
            deletedId, userId, DeletedDocTypes.Marker, asId, NewId: asId != entry.RecipeId, DeletedDocTypes.MarkerTtl);

        using var response = await CosmosStoreFailures.GuardAsync(
            token =>
            {
                var batch = container.CreateTransactionalBatch(new PartitionKey(userId))
                    .ReplaceItemStream(deletedId, Json(marker), new TransactionalBatchItemRequestOptions { IfMatchEtag = found.Version })
                    .CreateItemStream(Json(document))
                    .DeleteItem(deletedId + BodySuffix);
                if (photo is not null)
                {
                    batch.CreateItemStream(Json(new PhotoDocument(
                            CosmosRecipePhotoStore.RecordId(asId), userId, PhotoDocument.PhotoDocType, asId, photo.Hash, photo.Data)))
                        .DeleteItem(deletedId + PhotoSuffix);
                }

                return ExecuteAsync(batch, "restoring a deleted recipe", token);
            },
            _clock,
            cancellationToken);
        return response.StatusCode switch
        {
            HttpStatusCode.OK => new RestoreOutcome(
                RestoreStatus.Restored,
                new VersionedRecipe(
                    recipe.Value, response[1].ETag ?? throw new InvalidDataException("Cosmos DB saved a recipe without returning an ETag."))
                {
                    UnknownBytes = recipe.UnknownBytes,
                }),

            // The recipe's id, or that of a picture left there by a recipe that is gone: the next id has neither.
            HttpStatusCode.Conflict => new RestoreOutcome(RestoreStatus.IdTaken),

            // Restored or removed since it was found: 412 or 404 on the header, 404 on the rest.
            _ => new RestoreOutcome(RestoreStatus.Changed),
        };
    }

    public async Task RemoveAsync(string userId, string deletedId, CancellationToken cancellationToken)
    {
        if (!IsDeletedId(deletedId))
        {
            return;
        }

        // A marker stays: it is the answer to a restore whose first answer was lost, and holds no content.
        var stored = await ReadHeaderAsync(userId, deletedId, cancellationToken);
        if (stored?.Marker is not null)
        {
            return;
        }

        if (stored is { Header: { } header } && await RemoveInOneStepAsync(userId, header, stored.ETag, cancellationToken))
        {
            return;
        }

        // Something of it is gone already. The header only as it was read: it may be a marker by now.
        if (stored is not null)
        {
            await _eraser.DeleteOneAsync(userId, deletedId, stored.ETag, cancellationToken);
        }

        await _eraser.DeleteOneAsync(userId, deletedId + BodySuffix, null, cancellationToken);
        await _eraser.DeleteOneAsync(userId, deletedId + PhotoSuffix, null, cancellationToken);
    }

    public Task RemoveAllAsync(string userId, CancellationToken cancellationToken) =>
        _eraser.EraseAsync(userId, cancellationToken);

    /// <summary>The id a delete gives: the same for the same stored version, so one version is never kept twice.</summary>
    private static string DeletedIdOf(string recipeId, string etag) =>
        DeletedRecipe.IdPrefix + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(recipeId + "\n" + etag)));

    /// <summary>The header's id, and not that of a body or a picture.</summary>
    private static bool IsDeletedId(string id) =>
        id.Length == DeletedRecipe.IdPrefix.Length + HashLength
        && id.StartsWith(DeletedRecipe.IdPrefix, StringComparison.Ordinal)
        && id.AsSpan(DeletedRecipe.IdPrefix.Length).IndexOfAnyExcept("0123456789abcdef") < 0;

    private static DeletedRecipe EntryOf(DeletedHeaderDocument header) =>
        new(header.Id, header.RecipeId, header.Title, header.DeletedAt, header.Bytes);

    private static string? Text(JsonObject document, string name) =>
        document[name] is JsonValue value && value.GetValueKind() == JsonValueKind.String ? value.GetValue<string>() : null;

    private static MemoryStream Json<T>(T document) => new(JsonSerializer.SerializeToUtf8Bytes(document, RecipeJson.Options));

    /// <summary>
    /// The batch's answer when it succeeded or failed with a status its caller decides on: a conflict, a
    /// missing document, or another version. Any other failure is thrown.
    /// </summary>
    private static async Task<TransactionalBatchResponse> ExecuteAsync(TransactionalBatch batch, string what, CancellationToken cancellationToken)
    {
        var response = await batch.ExecuteAsync(cancellationToken);
        if (response.StatusCode is HttpStatusCode.Conflict or HttpStatusCode.NotFound or HttpStatusCode.PreconditionFailed)
        {
            return response;
        }

        try
        {
            CosmosBatchException.ThrowIfFailed(response, what);
            return response;
        }
        catch
        {
            response.Dispose();
            throw;
        }
    }

    /// <summary>
    /// The delete first, so that its failure is the one reported: 404, the recipe is gone; 412, it changed.
    /// Only the names of the fields needed here are looked at, so a recipe damaged elsewhere can be deleted.
    /// </summary>
    private async Task<MoveStep> MoveInOneStepAsync(
        string userId, string recipeId, string deletedId, Stored recipe, PhotoDocument? photo, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var body = JsonSerializer.SerializeToUtf8Bytes(
            new DeletedBodyDocument(
                deletedId + BodySuffix, userId, DeletedDocTypes.Body, JsonSerializer.SerializeToElement(recipe.Document), DeletedDocTypes.KeptTtl),
            RecipeJson.Options);
        var picture = photo is null
            ? null
            : JsonSerializer.SerializeToUtf8Bytes(
                new DeletedPhotoDocument(
                    deletedId + PhotoSuffix, userId, DeletedDocTypes.Photo, photo.Hash, photo.Data, DeletedDocTypes.KeptTtl),
                RecipeJson.Options);
        var blank = (DeletedHeaderDocument)DeletedHeaderDocument.Blank;
        var header = JsonSerializer.SerializeToUtf8Bytes(
            new DeletedHeaderDocument(
                deletedId,
                userId,
                DeletedDocTypes.Header,
                recipeId,
                Text(recipe.Document, "title") ?? blank.Title,
                IsoTimestamp.Format(now),
                body.Length + (picture?.Length ?? 0),
                photo?.Hash,
                DeletedDocTypes.KeptTtl),
            RecipeJson.Options);
        if (header.Length + body.Length + (picture?.Length ?? 0) > MaxDocumentBytes)
        {
            throw new DeletedRecipeTooLargeException();
        }

        try
        {
            using var response = await CosmosStoreFailures.GuardAsync(
                token =>
                {
                    var batch = container.CreateTransactionalBatch(new PartitionKey(userId))
                        .DeleteItem(recipeId, new TransactionalBatchItemRequestOptions { IfMatchEtag = recipe.ETag })
                        .CreateItemStream(new MemoryStream(header))
                        .CreateItemStream(new MemoryStream(body));
                    if (picture is not null)
                    {
                        batch.CreateItemStream(new MemoryStream(picture)).DeleteItem(CosmosRecipePhotoStore.RecordId(recipeId));
                    }

                    return ExecuteAsync(batch, "keeping a deleted recipe", token);
                },
                _clock,
                cancellationToken);
            return response.StatusCode switch
            {
                HttpStatusCode.OK => MoveStep.Done,
                HttpStatusCode.PreconditionFailed => MoveStep.RecipeChanged,
                HttpStatusCode.NotFound when response[0].StatusCode == HttpStatusCode.NotFound => MoveStep.RecipeIsGone,
                HttpStatusCode.NotFound => MoveStep.PhotoIsGone,
                _ => throw new CosmosBatchException(
                    response.StatusCode, response.RetryAfter, response.ActivityId, "keeping a deleted recipe"),
            };
        }
        catch (CosmosBatchException error) when (error.StatusCode == HttpStatusCode.RequestEntityTooLarge)
        {
            throw new DeletedRecipeTooLargeException(error);
        }
    }

    /// <summary>False, with nothing deleted, when a part of it is gone or the header is no longer as it was read.</summary>
    private async Task<bool> RemoveInOneStepAsync(
        string userId, DeletedHeaderDocument header, string etag, CancellationToken cancellationToken)
    {
        using var response = await CosmosStoreFailures.GuardAsync(
            token =>
            {
                var batch = container.CreateTransactionalBatch(new PartitionKey(userId))
                    .DeleteItem(header.Id, new TransactionalBatchItemRequestOptions { IfMatchEtag = etag })
                    .DeleteItem(header.Id + BodySuffix);
                if (header.PhotoHash is not null)
                {
                    batch.DeleteItem(header.Id + PhotoSuffix);
                }

                return ExecuteAsync(batch, "deleting a kept recipe for good", token);
            },
            _clock,
            cancellationToken);
        return response.IsSuccessStatusCode;
    }

    /// <summary>A document without what Cosmos DB adds, and its ETag; null when there is none.</summary>
    private Task<Stored?> ReadAsync(string userId, string id, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(
            async token =>
            {
                using var response = await container.ReadItemStreamAsync(id, new PartitionKey(userId), cancellationToken: token);
                if (response.StatusCode == HttpStatusCode.NotFound)
                {
                    return null;
                }

                response.EnsureSuccessStatusCode();
                var document = (await JsonNode.ParseAsync(response.Content, cancellationToken: token))?.AsObject()
                    ?? throw new InvalidDataException("Cosmos DB returned an empty document.");
                foreach (var name in SystemProperties)
                {
                    document.Remove(name);
                }

                return new Stored(
                    document, response.Headers.ETag ?? throw new InvalidDataException("Cosmos DB returned a document without an ETag."));
            },
            _clock,
            cancellationToken);

    private async Task<StoredHeader?> ReadHeaderAsync(string userId, string deletedId, CancellationToken cancellationToken)
    {
        if (!IsDeletedId(deletedId) || await ReadAsync(userId, deletedId, cancellationToken) is not { } stored)
        {
            return null;
        }

        var document = JsonSerializer.SerializeToElement(stored.Document);
        return Text(stored.Document, "docType") == DeletedDocTypes.Marker
            ? new StoredHeader(null, StoredDocument<DeletedMarkerDocument>.Read(document).Value, stored.ETag)
            : new StoredHeader(StoredDocument<DeletedHeaderDocument>.Read(document).Value, null, stored.ETag);
    }

    /// <summary>The recipe's document as it was; null when it is not kept (any more).</summary>
    private async Task<JsonElement?> ReadBodyAsync(string userId, string deletedId, CancellationToken cancellationToken) =>
        IsDeletedId(deletedId) && await ReadAsync(userId, deletedId + BodySuffix, cancellationToken) is { } stored
            ? StoredDocument<DeletedBodyDocument>.Read(JsonSerializer.SerializeToElement(stored.Document)).Value.Recipe
            : null;

    private async Task<T?> ReadPhotoAsync<T>(string userId, string id, CancellationToken cancellationToken)
        where T : class =>
        await ReadAsync(userId, id, cancellationToken) is { } stored
            ? StoredDocument<T>.Read(JsonSerializer.SerializeToElement(stored.Document)).Value
            : null;

    private sealed record Stored(JsonObject Document, string ETag);

    /// <summary>What is under a deleted recipe's id: the header, or the marker of a restore.</summary>
    private sealed record StoredHeader(DeletedHeaderDocument? Header, DeletedMarkerDocument? Marker, string ETag);

    private enum MoveStep
    {
        Done,
        RecipeIsGone,
        RecipeChanged,

        /// <summary>The recipe names a picture that is no longer there.</summary>
        PhotoIsGone,
    }
}
