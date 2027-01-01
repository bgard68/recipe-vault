using System.Text.Json;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The per-user documents (meal plan, shopping list) in PostgreSQL, each in its user's partition under a
/// fixed id per kind, so that of two first saves exactly one wins. Stored in the same form as in Cosmos DB
/// (<see cref="UserDocumentRecord{T}"/>). A replace keeps the fields only a newer version of the app knows.
/// </summary>
internal sealed class PostgresUserDocumentStore(PostgresDatabase database) : IUserDocumentStore
{
    public async Task<VersionedUserDocument<T>?> GetAsync<T>(string userId, string kind, CancellationToken cancellationToken)
        where T : class
    {
        var row = await database.ReadAsync(
            userId, (documents, token) => documents.FindAsync(UserDocumentRecord.IdFor(kind), token), cancellationToken);
        return row is null ? null : new VersionedUserDocument<T>(Parse<T>(row).Value.Content, row.Version);
    }

    public async Task<string?> TryCreateAsync<T>(string userId, string kind, T document, CancellationToken cancellationToken)
        where T : class
    {
        var created = Write(kind, new StoredDocument<UserDocumentRecord<T>>(Record(userId, kind, document)));
        return await database.WriteAsync(userId, (documents, token) => documents.InsertAsync(created, token), cancellationToken)
            ? created.Version
            : null;
    }

    public Task<string?> TryReplaceAsync<T>(string userId, string kind, T document, string version, CancellationToken cancellationToken)
        where T : class =>
        database.WriteAsync(
            userId,
            async (documents, token) =>
            {
                if (await documents.LockAtAsync(UserDocumentRecord.IdFor(kind), version, token) is not { Row: { } row })
                {
                    return null;
                }

                var replacement = Write(kind, Parse<T>(row).WithValue(Record(userId, kind, document)));
                return await documents.ReplaceAsync(replacement, version, token) ? replacement.Version : null;
            },
            cancellationToken);

    public Task DeleteAsync(string userId, string kind, CancellationToken cancellationToken) =>
        database.WriteAsync(userId, (documents, token) => documents.DeleteAsync(UserDocumentRecord.IdFor(kind), token), cancellationToken);

    private static UserDocumentRecord<T> Record<T>(string userId, string kind, T document)
        where T : class =>
        new(UserDocumentRecord.IdFor(kind), userId, UserDocumentRecord.UserDocumentDocType, document);

    private static DocumentWrite Write<T>(string kind, StoredDocument<UserDocumentRecord<T>> record)
        where T : class =>
        new(UserDocumentRecord.IdFor(kind), UserDocumentRecord.UserDocumentDocType, JsonSerializer.Serialize(record, RecipeJson.Options));

    private static StoredDocument<UserDocumentRecord<T>> Parse<T>(DocumentRow row)
        where T : class =>
        JsonSerializer.Deserialize<StoredDocument<UserDocumentRecord<T>>>(row.Body, RecipeJson.Options) is { Value.Content: not null } record
            ? record
            : throw new InvalidDataException("PostgreSQL returned a user document without content.");
}
