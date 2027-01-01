using System.Text.Json;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The users' own pictures in PostgreSQL, each a document in its owner's partition, under the id it has in
/// Cosmos DB too. The picture itself is in the <c>data</c> column as it is, so nothing that lists or counts
/// reads one. Picture and recipe change in one transaction, the recipe first.
/// </summary>
internal sealed class PostgresRecipePhotoStore(PostgresDatabase database) : IRecipePhotoStore
{
    public async Task<StoredRecipePhoto?> GetAsync(string userId, string recipeId, CancellationToken cancellationToken)
    {
        var row = await database.ReadAsync(
            userId, (documents, token) => documents.FindWithDataAsync(RecipePhotoIds.RecordId(recipeId), token), cancellationToken);
        return row is null
            ? null
            : new StoredRecipePhoto(
                Parse(row).Hash, row.Data ?? throw new InvalidDataException("PostgreSQL holds a photo without its picture."), row.Version);
    }

    public Task<IReadOnlyList<RecipePhotoEntry>> ListAsync(string userId, CancellationToken cancellationToken) =>
        database.ReadAsync<IReadOnlyList<RecipePhotoEntry>>(
            userId,
            async (documents, token) => await documents.ListAsync(RecipePhotoIds.PhotoDocType, token).Select(Entry).ToListAsync(token),
            cancellationToken);

    public Task<int> CountAsync(string userId, CancellationToken cancellationToken) =>
        database.ReadAsync(userId, (documents, token) => documents.CountAsync(RecipePhotoIds.PhotoDocType, token), cancellationToken);

    public Task<ReplaceOutcome> TrySaveAsync(Recipe recipe, string version, JpegPhoto photo, CancellationToken cancellationToken)
    {
        // Written whole: a new picture starts afresh, without what a newer version of the app kept
        // about the one it replaces.
        var document = PhotoRecord.Write(recipe.UserId, recipe.Id, photo.Hash, photo.Bytes.ToArray());
        return ReplaceRecipeAndAsync(recipe, version, (documents, token) => documents.UpsertAsync([document], token), cancellationToken);
    }

    public Task<ReplaceOutcome> TryRemoveAsync(Recipe recipe, string version, CancellationToken cancellationToken) =>
        ReplaceRecipeAndAsync(
            recipe, version, (documents, token) => documents.DeleteAsync(RecipePhotoIds.RecordId(recipe.Id), token), cancellationToken);

    public Task DeleteAsync(string userId, string recipeId, string version, CancellationToken cancellationToken) =>
        database.WriteAsync(
            userId,
            (documents, token) => documents.DeleteVersionAsync(RecipePhotoIds.RecordId(recipeId), version, token),
            cancellationToken);

    private Task<ReplaceOutcome> ReplaceRecipeAndAsync(
        Recipe recipe, string version, Func<DocumentWriter, CancellationToken, Task> changePhoto, CancellationToken cancellationToken) =>
        database.WriteAsync(
            recipe.UserId,
            async (documents, token) =>
            {
                var outcome = await StoredPostgresRecipe.ReplaceAsync(documents, recipe, version, token);
                if (outcome.Status == ReplaceStatus.Replaced)
                {
                    await changePhoto(documents, token);
                }

                return outcome;
            },
            cancellationToken);

    /// <summary>A picture that does not say whose it is could not be deleted, so it is an error and not left out unnoticed.</summary>
    private static RecipePhotoEntry Entry(DocumentRow row) =>
        Parse(row) is { RecipeId.Length: > 0 } photo
            ? new RecipePhotoEntry(photo.RecipeId, photo.Hash, row.Version)
            : throw new InvalidDataException("PostgreSQL returned a photo without a recipe id.");

    private static PhotoRecord Parse(DocumentRow row) =>
        JsonSerializer.Deserialize<StoredDocument<PhotoRecord>>(row.Body, RecipeJson.Options)?.Value
        ?? throw new InvalidDataException("PostgreSQL returned an empty photo document.");
}

/// <summary>A picture's own document. Cosmos DB has the picture in it too, as base64.</summary>
internal sealed record PhotoRecord(string Id, string UserId, string DocType, string RecipeId, string Hash) : IStoredBlank
{
    /// <summary>The hash matches no recipe's, so a document without its fields is never shown.</summary>
    public static object Blank => new PhotoRecord(Id: "", UserId: "", DocType: "", RecipeId: "", Hash: "");

    public static DocumentWrite Write(string userId, string recipeId, string hash, byte[] jpeg)
    {
        var id = RecipePhotoIds.RecordId(recipeId);
        var record = new PhotoRecord(id, userId, RecipePhotoIds.PhotoDocType, recipeId, hash);
        return new DocumentWrite(id, RecipePhotoIds.PhotoDocType, JsonSerializer.Serialize(record, RecipeJson.Options), Data: jpeg);
    }
}
