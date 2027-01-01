using System.Text.Json;
using RecipeVault.Application.Publishing;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The publications in PostgreSQL, all in the one partition no user can have (<see cref="Publication.Partition"/>),
/// in the form and under the ids they have in Cosmos DB (<see cref="PublicationDocument"/>). Each is a document
/// and its picture a second one, whose bytes are in the <c>data</c> column. Both change in one transaction, the
/// publication first. Every method names that partition itself, so none can reach a user's own documents.
/// </summary>
internal sealed class PostgresPublicationStore(PostgresDatabase database) : IPublicationStore
{
    public Task<IReadOnlyList<VersionedPublication>> ListAsync(CancellationToken cancellationToken) =>
        database.ReadLongAsync<IReadOnlyList<VersionedPublication>>(
            Publication.Partition,
            async (documents, token) =>
                await documents.ListAsync(PublicationDocument.PublicationDocType, token).Select(Read).ToListAsync(token),
            cancellationToken);

    public async Task<VersionedPublication?> GetAsync(string ownerId, string recipeId, CancellationToken cancellationToken)
    {
        var id = PublicationIds.RecordId(ownerId, recipeId);
        var row = await database.ReadAsync(Publication.Partition, (documents, token) => documents.FindAsync(id, token), cancellationToken);
        return row is null ? null : Read(row);
    }

    public Task<bool> TrySaveAsync(
        Publication publication, VersionedPublication? replaces, PublicPhoto? photo, CancellationToken cancellationToken)
    {
        if (publication.Content.Photo != photo?.Hash)
        {
            throw new ArgumentException("A publication is saved with the picture it names.", nameof(photo));
        }

        // Written whole: publishing again starts afresh, without what a newer version of the app kept
        // about what it replaces.
        var id = PublicationIds.RecordId(publication.OwnerId, publication.RecipeId);
        var document = new DocumentWrite(
            id, PublicationDocument.PublicationDocType, JsonSerializer.Serialize(PublicationDocument.From(id, publication), RecipeJson.Options));
        var picture = photo is null ? null : PublicPhotoRecord.Write(id, photo);

        return database.WriteAsync(
            Publication.Partition,
            async (documents, token) =>
            {
                var saved = replaces is null
                    ? await PostgresPublicationLimit.InsertIfRoomAsync(documents, document, publication.OwnerId, token)
                    : await documents.ReplaceAsync(document, replaces.Version, token);
                if (!saved)
                {
                    documents.Abandon();
                    return false;
                }

                if (picture is null)
                {
                    await documents.DeleteAsync(PublicationIds.PhotoId(id), token);
                }
                else
                {
                    await documents.UpsertAsync([picture], token);
                }

                return true;
            },
            cancellationToken);
    }

    public Task<bool> TryDeleteAsync(VersionedPublication stored, CancellationToken cancellationToken)
    {
        var id = PublicationIds.RecordId(stored.Publication.OwnerId, stored.Publication.RecipeId);
        return database.WriteAsync(
            Publication.Partition,
            async (documents, token) =>
            {
                if (await documents.LockVersionAsync(id, token) is not { } version)
                {
                    return true;
                }

                if (!string.Equals(version, stored.Version, StringComparison.Ordinal))
                {
                    return false;
                }

                await documents.DeleteAsync(id, token);
                await documents.DeleteAsync(PublicationIds.PhotoId(id), token);
                return true;
            },
            cancellationToken);
    }

    public async Task<PublicPhoto?> GetPhotoAsync(string ownerId, string recipeId, CancellationToken cancellationToken)
    {
        var id = PublicationIds.PhotoId(PublicationIds.RecordId(ownerId, recipeId));
        var row = await database.ReadAsync(
            Publication.Partition, (documents, token) => documents.FindWithDataAsync(id, token), cancellationToken);
        return row is null ? null : PublicPhotoRecord.Read(row);
    }

    internal static VersionedPublication Read(DocumentRow row) =>
        JsonSerializer.Deserialize<StoredDocument<PublicationDocument>>(row.Body, RecipeJson.Options) is { } stored
            ? new VersionedPublication(stored.Value.ToPublication(), row.Version)
            : throw new InvalidDataException("PostgreSQL returned an empty publication.");
}

/// <summary>A publication's picture as stored, which Cosmos DB has in it too, as base64. It names nobody.</summary>
internal sealed record PublicPhotoRecord(string Id, string UserId, string DocType, string Hash) : IStoredBlank
{
    /// <summary>The hash is no picture's, so a document without its fields is never shown.</summary>
    public static object Blank => new PublicPhotoRecord(Id: "", UserId: "", DocType: "", Hash: "");

    /// <param name="publicationId">The id of the publication's own document.</param>
    /// <param name="photo">The picture.</param>
    public static DocumentWrite Write(string publicationId, PublicPhoto photo)
    {
        var record = new PublicPhotoRecord(
            PublicationIds.PhotoId(publicationId), Publication.Partition, PublicationIds.PhotoDocType, photo.Hash);
        return new DocumentWrite(
            record.Id, record.DocType, JsonSerializer.Serialize(record, RecipeJson.Options), Data: photo.Jpeg.ToArray());
    }

    public static PublicPhoto Read(DocumentRow row)
    {
        var record = JsonSerializer.Deserialize<StoredDocument<PublicPhotoRecord>>(row.Body, RecipeJson.Options)?.Value
            ?? throw new InvalidDataException("PostgreSQL returned an empty public photo.");
        return new PublicPhoto(
            record.Hash, row.Data ?? throw new InvalidDataException("PostgreSQL holds a public photo without its picture."));
    }
}
