using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Deletes kept recipes for good, expired ones too: one of them, or everything of this feature that a user has.
/// Not paced, unlike in Cosmos DB, where all users share a number of request units a second: a delete
/// here takes nothing that another user waits for.
/// </summary>
internal sealed class PostgresDeletedRecipeRemoval(PostgresDatabase database)
{
    /// <summary>Kept recipes deleted in one transaction: few, because each can have a picture, so its locks are short.</summary>
    public const int LotSize = 10;

    private static readonly string[] HeadersAndMarkers = [DeletedDocTypes.Header, DeletedDocTypes.Marker];

    private static readonly string[] Contents = [DeletedDocTypes.Body, DeletedDocTypes.Photo];

    /// <summary>A marker stays: it is the answer to a restore whose first answer was lost, and holds no content.</summary>
    public Task RemoveAsync(string userId, string deletedId, CancellationToken cancellationToken) =>
        PostgresDeletedRecipeDocuments.IsDeletedId(deletedId)
            ? database.WriteAsync(
                userId,
                async (documents, token) =>
                {
                    var header = await documents.LockAsync(deletedId, token);
                    if (header is null)
                    {
                        // Gone, or expired, and then the lock did not wait for a restore that began just before
                        // that. Such a restore has the body locked, so this waits for it and then sees its marker.
                        await documents.DeleteManyAsync(
                            [PostgresDeletedRecipeDocuments.BodyId(deletedId), PostgresDeletedRecipeDocuments.PhotoId(deletedId)], token);
                        header = await documents.FindAlsoExpiredAsync(deletedId, token);
                    }

                    if (header is null || !PostgresDeletedRecipeDocuments.IsMarker(header))
                    {
                        await documents.DeleteManyAsync(PostgresDeletedRecipeDocuments.AllIds(deletedId), token);
                    }

                    return true;
                },
                cancellationToken)
            : Task.CompletedTask;

    /// <summary>
    /// In lots, each all or nothing for whole recipes, so a stop half-way leaves none in part and the same
    /// call again finishes. One deleted meanwhile may stay whole.
    /// </summary>
    public async Task RemoveAllAsync(string userId, CancellationToken cancellationToken)
    {
        await RemoveWhatHasAsync(HeadersAndMarkers, userId, cancellationToken);

        // Contents without a header, as a purge that stopped between two lots leaves them for a while. Only
        // now, because listing them reads them, and by now there are hardly ever any.
        await RemoveWhatHasAsync(Contents, userId, cancellationToken);
    }

    /// <summary>Removes every kept recipe that has a document of one of these kinds, with all of its documents.</summary>
    private async Task RemoveWhatHasAsync(string[] docTypes, string userId, CancellationToken cancellationToken)
    {
        var deletedIds = await database.ReadLongAsync(
            userId,
            async (documents, token) =>
            {
                var ids = new SortedSet<string>(StringComparer.Ordinal);
                foreach (var docType in docTypes)
                {
                    await foreach (var row in documents.ListAlsoExpiredAsync(docType, token))
                    {
                        ids.Add(PostgresDeletedRecipeDocuments.DeletedIdOf(row));
                    }
                }

                return ids;
            },
            cancellationToken);
        foreach (var lot in deletedIds.Chunk(LotSize))
        {
            await database.WriteAsync(
                userId,
                async (documents, token) =>
                {
                    await documents.DeleteManyAsync(lot.SelectMany(PostgresDeletedRecipeDocuments.AllIds), token);
                    return true;
                },
                cancellationToken);
        }
    }
}
