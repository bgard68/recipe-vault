using System.Text.Json;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The lookups from a link's hash to whose recipe it is for: the one place where a request without a signed-in
/// user chooses a partition. It only ever names <see cref="ShareLookup.PartitionFor"/>, whose prefix no user
/// id may have, and in it only <see cref="ShareIds.LookupId"/>, so no hash reaches anything else.
/// <para>
/// A pending lookup ends by its <c>expires_at</c>. Its body has no <c>ttl</c>, which is how Cosmos DB says the same.
/// </para>
/// </summary>
internal sealed class PostgresRecipeShareLookups(PostgresDatabase database, TimeProvider clock)
{
    private const string Id = ShareIds.LookupId;

    public async Task<ShareLookup?> FindByTokenHashAsync(string tokenHash, CancellationToken cancellationToken)
    {
        if (!PostgresText.CanStore(tokenHash))
        {
            return null;
        }

        var row = await database.ReadAsync(
            ShareLookup.PartitionFor(tokenHash), (documents, token) => documents.FindAsync(Id, token), cancellationToken);
        if (row is null)
        {
            return null;
        }

        var lookup = JsonSerializer.Deserialize<StoredDocument<LookupDocument>>(row.Body, RecipeJson.Options)?.Value
            ?? throw new InvalidDataException("PostgreSQL returned an empty share lookup.");
        return new ShareLookup(tokenHash, lookup.OwnerId, lookup.RecipeId);
    }

    /// <summary>
    /// One that is there already is this same lookup, because the partition is named after a fresh 256-bit
    /// random token: an earlier try was stored and its answer lost. So it is no matter which was first.
    /// </summary>
    public Task AddPendingAsync(ShareLookup lookup, CancellationToken cancellationToken)
    {
        var pending = Write(lookup, clock.GetUtcNow() + IRecipeShareStore.PendingLifetime);
        return database.WriteAsync(lookup.Partition, (documents, token) => documents.InsertAsync(pending, token), cancellationToken);
    }

    public Task<bool> ConfirmAsync(ShareLookup lookup, CancellationToken cancellationToken)
    {
        var permanent = Write(lookup, expiresAt: null);
        return database.WriteAsync(
            lookup.Partition,
            async (documents, token) =>
                await documents.LockVersionAsync(Id, token) is { } version && await documents.ReplaceAsync(permanent, version, token),
            cancellationToken);
    }

    public Task DeleteByTokenHashAsync(string tokenHash, CancellationToken cancellationToken) =>
        PostgresText.CanStore(tokenHash)
            ? database.WriteAsync(
                ShareLookup.PartitionFor(tokenHash), (documents, token) => documents.DeleteAsync(Id, token), cancellationToken)
            : Task.CompletedTask;

    private static DocumentWrite Write(ShareLookup lookup, DateTimeOffset? expiresAt)
    {
        var document = LookupDocument.From(lookup, ttl: null);
        return new DocumentWrite(
            document.Id, document.DocType, JsonSerializer.Serialize(document, RecipeJson.Options), ExpiresAt: expiresAt);
    }
}
