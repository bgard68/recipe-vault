using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Deletes a recipe and keeps it, with its picture, in one transaction. The recipe is locked first
/// (<c>SELECT ... FOR UPDATE</c>), so nothing can change it between reading and deleting it: a second delete
/// waits and then finds none, and a delete without a version never has to try again.
/// <para>
/// Never throws <see cref="DeletedRecipeTooLargeException"/>: that is for Cosmos DB's limit on one batch, and
/// whatever fits in this table fits in it a second time.
/// </para>
/// </summary>
internal sealed class PostgresDeletedRecipeMove(PostgresDatabase database)
{
    public Task<MoveOutcome> MoveAsync(
        string userId, string recipeId, string? version, DateTimeOffset now, CancellationToken cancellationToken) =>
        ReservedIds.IsReserved(recipeId)
            ? Task.FromResult(new MoveOutcome(MoveStatus.NotFound))
            : database.WriteAsync(
                userId, (documents, token) => MoveAsync(documents, userId, recipeId, version, now, token), cancellationToken);

    private static async Task<MoveOutcome> MoveAsync(
        DocumentWriter documents, string userId, string recipeId, string? version, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var locked = version is not null
            ? await documents.LockAtAsync(recipeId, version, cancellationToken)
            : await documents.LockAsync(recipeId, cancellationToken) is { } any ? new LockedDocument(any) : null;
        if (locked is null)
        {
            return new MoveOutcome(MoveStatus.NotFound);
        }

        if (locked.Row is not { } recipe)
        {
            return new MoveOutcome(MoveStatus.Conflict);
        }

        // Only the fields needed here are looked at, so a recipe damaged elsewhere can be deleted.
        var content = JsonSerializer.Deserialize<JsonElement>(recipe.Body, RecipeJson.Options);
        var photoId = RecipePhotoIds.RecordId(recipeId);
        var photo = Text(content, "photo") is null ? null : await documents.FindWithDataAsync(photoId, cancellationToken);
        var deletedId = DeletedIdOf(recipeId, recipe.Version);
        var kept = Documents(userId, recipeId, deletedId, content, photo, now);
        if (await documents.InsertMissingAsync(kept, cancellationToken) != kept.Count)
        {
            // A version is never used twice, so this is a bug; thrown, so that the recipe is not deleted.
            throw new InvalidOperationException("The same version of a recipe is kept already; nothing was deleted.");
        }

        await documents.DeleteAsync(recipeId, cancellationToken);
        await documents.DeleteAsync(photoId, cancellationToken);
        return new MoveOutcome(MoveStatus.Moved, deletedId);
    }

    /// <summary>The header, the body and, when there is one, the picture. All expire at the same moment.</summary>
    private static List<DocumentWrite> Documents(
        string userId, string recipeId, string deletedId, JsonElement content, DocumentRow? photo, DateTimeOffset now)
    {
        var expiresAt = now.AddSeconds(DeletedDocTypes.KeptTtl);
        var bodyId = PostgresDeletedRecipeDocuments.BodyId(deletedId);
        var body = PostgresDeletedRecipeDocuments.Json(
            new DeletedBodyDocument(bodyId, userId, DeletedDocTypes.Body, content, DeletedDocTypes.KeptTtl));

        // A picture's row without its bytes, which nothing in the app writes, is no picture to bring back.
        var hash = photo?.Data is null ? null : PostgresDeletedRecipeDocuments.Parse<PhotoRecord>(photo).Hash;
        var blank = (DeletedHeaderDocument)DeletedHeaderDocument.Blank;
        var header = new DeletedHeaderDocument(
            deletedId,
            userId,
            DeletedDocTypes.Header,
            recipeId,
            Text(content, "title") ?? blank.Title,
            IsoTimestamp.Format(now),
            Encoding.UTF8.GetByteCount(body) + (photo?.Data?.Length ?? 0),
            hash,
            DeletedDocTypes.KeptTtl);
        List<DocumentWrite> documents =
        [
            new(deletedId, DeletedDocTypes.Header, PostgresDeletedRecipeDocuments.Json(header), SortKey: header.DeletedAt, ExpiresAt: expiresAt),
            new(bodyId, DeletedDocTypes.Body, body, ExpiresAt: expiresAt),
        ];
        if (hash is not null)
        {
            var id = PostgresDeletedRecipeDocuments.PhotoId(deletedId);
            var record = new DeletedPhotoRecord(id, userId, DeletedDocTypes.Photo, hash, DeletedDocTypes.KeptTtl);
            documents.Add(new(id, DeletedDocTypes.Photo, PostgresDeletedRecipeDocuments.Json(record), Data: photo!.Data, ExpiresAt: expiresAt));
        }

        return documents;
    }

    /// <summary>The id a delete gives: the same for the same stored version, so one version is never kept twice.</summary>
    private static string DeletedIdOf(string recipeId, string version) =>
        DeletedRecipe.IdPrefix + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(recipeId + "\n" + version)));

    private static string? Text(JsonElement document, string name) =>
        document.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
