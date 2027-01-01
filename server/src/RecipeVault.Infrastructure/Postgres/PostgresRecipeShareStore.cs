using System.Text.Json;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Shares in PostgreSQL. The owner's record is a document in the owner's partition, in the form and under
/// the id it has in Cosmos DB (<see cref="ShareDocument"/>). The lookups, which anybody's request may read,
/// are in partitions of their own, and only <see cref="PostgresRecipeShareLookups"/> reaches those.
/// </summary>
internal sealed class PostgresRecipeShareStore(PostgresDatabase database, TimeProvider clock) : IRecipeShareStore
{
    private readonly PostgresRecipeShareLookups _lookups = new(database, clock);

    public async Task<VersionedRecipeShare?> GetAsync(string userId, string recipeId, CancellationToken cancellationToken)
    {
        // A lookup that lacks its owner names nobody (LookupDocument.Blank), and a link is opened with what it names.
        if (userId.Length == 0)
        {
            return null;
        }

        var row = await database.ReadAsync(
            userId, (documents, token) => documents.FindAsync(ShareIds.RecordId(recipeId), token), cancellationToken);
        if (row is null)
        {
            return null;
        }

        var record = Parse(row);
        return new VersionedRecipeShare(
            new RecipeShare(record.UserId, record.RecipeId, record.TokenHash, record.RecipeCreatedAt), row.Version);
    }

    /// <summary>Written whole: a new link starts afresh, without what a newer version of the app kept about the one it replaces.</summary>
    public Task<bool> TrySaveAsync(RecipeShare share, string? version, CancellationToken cancellationToken)
    {
        var record = new ShareDocument(
            ShareIds.RecordId(share.RecipeId),
            share.UserId,
            ShareDocument.ShareDocType,
            share.RecipeId,
            share.TokenHash,
            share.RecipeCreatedAt);
        var document = new DocumentWrite(record.Id, record.DocType, JsonSerializer.Serialize(record, RecipeJson.Options));
        return database.WriteAsync(
            share.UserId,
            (documents, token) => version is null
                ? documents.InsertAsync(document, token)
                : documents.ReplaceAsync(document, version, token),
            cancellationToken);
    }

    public Task<bool> TryDeleteAsync(string userId, string recipeId, string version, CancellationToken cancellationToken) =>
        database.WriteAsync(
            userId,
            async (documents, token) =>
            {
                var id = ShareIds.RecordId(recipeId);
                return await documents.LockVersionAsync(id, token) is not { } stored
                    || (string.Equals(stored, version, StringComparison.Ordinal) && await documents.DeleteVersionAsync(id, version, token));
            },
            cancellationToken);

    /// <summary>
    /// A record that does not say which recipe it is for is left out, as Cosmos DB's query does: nothing
    /// could find it by that recipe's id.
    /// </summary>
    public Task<IReadOnlyList<string>> ListRecipeIdsAsync(string userId, CancellationToken cancellationToken) =>
        database.ReadLongAsync<IReadOnlyList<string>>(
            userId,
            async (documents, token) => await documents.ListAsync(ShareDocument.ShareDocType, token)
                .Select(row => Parse(row).RecipeId)
                .Where(recipeId => recipeId.Length > 0)
                .ToListAsync(token),
            cancellationToken);

    public Task AddPendingLookupAsync(ShareLookup lookup, CancellationToken cancellationToken) =>
        _lookups.AddPendingAsync(lookup, cancellationToken);

    public Task<bool> ConfirmLookupAsync(ShareLookup lookup, CancellationToken cancellationToken) =>
        _lookups.ConfirmAsync(lookup, cancellationToken);

    public Task<ShareLookup?> GetLookupAsync(string tokenHash, CancellationToken cancellationToken) =>
        _lookups.FindByTokenHashAsync(tokenHash, cancellationToken);

    public Task DeleteLookupAsync(string tokenHash, CancellationToken cancellationToken) =>
        _lookups.DeleteByTokenHashAsync(tokenHash, cancellationToken);

    private static ShareDocument Parse(DocumentRow row) =>
        JsonSerializer.Deserialize<StoredDocument<ShareDocument>>(row.Body, RecipeJson.Options)?.Value
        ?? throw new InvalidDataException("PostgreSQL returned an empty share record.");
}
