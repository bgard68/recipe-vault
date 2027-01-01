using System.Text.Json;
using RecipeVault.Application.Publishing;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The links in PostgreSQL: one document for the whole site, beside the publications in the partition no user
/// can have (<see cref="Publication.Partition"/>), in the form and under the id it has in Cosmos DB
/// (<see cref="BuiltInLinksDocument"/>). Its kind is its own, so no list of publications returns it.
/// </summary>
internal sealed class PostgresBuiltInLinkStore(PostgresDatabase database) : IBuiltInLinkStore
{
    private const string Id = BuiltInLinksDocument.DocumentId;

    public async Task<VersionedBuiltInLinks?> GetAsync(CancellationToken cancellationToken)
    {
        var row = await database.ReadAsync(
            Publication.Partition, (documents, token) => documents.FindAsync(Id, token), cancellationToken);
        return row is null ? null : new VersionedBuiltInLinks(Parse(row).Value.ToLinks(), row.Version);
    }

    public Task<bool> TrySaveAsync(BuiltInLinks links, VersionedBuiltInLinks? replaces, CancellationToken cancellationToken)
    {
        if (replaces is null)
        {
            var first = Write(Afresh(links));
            return database.WriteAsync(Publication.Partition, (documents, token) => documents.InsertAsync(first, token), cancellationToken);
        }

        return database.WriteAsync(
            Publication.Partition,
            async (documents, token) =>
                await documents.LockAsync(Id, token) is { } row
                && string.Equals(row.Version, replaces.Version, StringComparison.Ordinal)
                && await documents.ReplaceAsync(Write(Merge(links, Parse(row))), replaces.Version, token),
            cancellationToken);
    }

    public Task<bool> TryDeleteAsync(VersionedBuiltInLinks stored, CancellationToken cancellationToken) =>
        database.WriteAsync(
            Publication.Partition,
            async (documents, token) =>
                await documents.LockVersionAsync(Id, token) is not { } version
                || (string.Equals(version, stored.Version, StringComparison.Ordinal)
                    && await documents.DeleteVersionAsync(Id, version, token)),
            cancellationToken);

    /// <summary>The same owner's keeps the fields this version does not know; nothing of somebody else's stays.</summary>
    private static StoredDocument<BuiltInLinksDocument> Merge(BuiltInLinks links, StoredDocument<BuiltInLinksDocument> stored) =>
        stored.Value.OwnerId == links.OwnerId
            ? stored.WithValue(BuiltInLinksDocument.From(links, stored.Value.Links))
            : Afresh(links);

    private static StoredDocument<BuiltInLinksDocument> Afresh(BuiltInLinks links) => new(BuiltInLinksDocument.From(links, before: null));

    private static DocumentWrite Write(StoredDocument<BuiltInLinksDocument> document) =>
        new(Id, BuiltInLinksDocument.LinksDocType, JsonSerializer.Serialize(document, RecipeJson.Options));

    private static StoredDocument<BuiltInLinksDocument> Parse(DocumentRow row) =>
        JsonSerializer.Deserialize<StoredDocument<BuiltInLinksDocument>>(row.Body, RecipeJson.Options)
        ?? throw new InvalidDataException("PostgreSQL returned an empty document of links.");
}
