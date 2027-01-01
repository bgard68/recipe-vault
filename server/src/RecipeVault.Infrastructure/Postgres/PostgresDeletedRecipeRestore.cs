using System.Text.Json;
using System.Text.Json.Nodes;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Puts a deleted recipe back with its picture, and leaves the marker, in one transaction: first the marker
/// in the header's place, on condition that the header is as it was found, and then the recipe. If its id is
/// taken, nothing of that is stored. The header is locked before the recipe, which cannot block a delete:
/// that one never waits for the header of a recipe that was deleted before.
/// </summary>
internal sealed class PostgresDeletedRecipeRestore(PostgresDatabase database, TimeProvider clock)
{
    public Task<RestoreOutcome> TryRestoreAsync(
        string userId, string deletedId, DeletedRecipeFound found, string asId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(found);
        if (ReservedIds.IsReserved(asId))
        {
            throw new ArgumentException("That recipe id is reserved.", nameof(asId));
        }

        return found.Entry is null || found.Content is null || !PostgresDeletedRecipeDocuments.IsDeletedId(deletedId)
            ? Task.FromResult(new RestoreOutcome(RestoreStatus.Changed))
            : database.WriteAsync(
                userId,
                async (documents, token) =>
                {
                    var outcome = await RestoreAsync(documents, userId, deletedId, found.Version, asId, token);
                    if (outcome.Status != RestoreStatus.Restored)
                    {
                        documents.Abandon();
                    }

                    return outcome;
                },
                cancellationToken);
    }

    /// <summary>Any other answer than <see cref="RestoreStatus.Restored"/> may leave changes, which the caller abandons.</summary>
    private async Task<RestoreOutcome> RestoreAsync(
        DocumentWriter documents, string userId, string deletedId, string version, string asId, CancellationToken cancellationToken)
    {
        // The body is locked too, for PostgresDeletedRecipeRemoval. It is read as it is stored: what was found
        // holds only the fields this version knows.
        var bodyId = PostgresDeletedRecipeDocuments.BodyId(deletedId);
        if (await documents.LockAsync(deletedId, cancellationToken) is not { } row
            || !string.Equals(row.Version, version, StringComparison.Ordinal)
            || PostgresDeletedRecipeDocuments.IsMarker(row)
            || await documents.LockAsync(bodyId, cancellationToken) is not { } body)
        {
            return new RestoreOutcome(RestoreStatus.Changed);
        }

        var header = PostgresDeletedRecipeDocuments.Parse<DeletedHeaderDocument>(row);
        var photoId = PostgresDeletedRecipeDocuments.PhotoId(deletedId);
        var photo = header.PhotoHash is null ? null : await documents.FindWithDataAsync(photoId, cancellationToken);
        if (!await documents.ReplaceAsync(Marker(userId, deletedId, asId, header.RecipeId), version, cancellationToken))
        {
            // It is locked and at that version, so its time has just ended. The picture ends at the same
            // moment, so one that was no longer seen above never leads to the recipe without it.
            return new RestoreOutcome(RestoreStatus.Changed);
        }

        var (recipe, document) = RecipeAs(asId, PostgresDeletedRecipeDocuments.Parse<DeletedBodyDocument>(body).Recipe);
        if (!await documents.InsertAsync(document, cancellationToken))
        {
            return new RestoreOutcome(RestoreStatus.IdTaken);
        }

        // Also when only a picture has the id, left there by a recipe that is gone: the next id has neither.
        if (photo?.Data is { } jpeg
            && !await documents.InsertAsync(
                PhotoRecord.Write(userId, asId, PostgresDeletedRecipeDocuments.Parse<DeletedPhotoRecord>(photo).Hash, jpeg), cancellationToken))
        {
            return new RestoreOutcome(RestoreStatus.IdTaken);
        }

        await documents.DeleteManyAsync([bodyId, photoId], cancellationToken);
        return new RestoreOutcome(
            RestoreStatus.Restored, new VersionedRecipe(recipe.Value, document.Version) { UnknownBytes = recipe.UnknownBytes });
    }

    private DocumentWrite Marker(string userId, string deletedId, string asId, string oldId)
    {
        var marker = new DeletedMarkerDocument(
            deletedId, userId, DeletedDocTypes.Marker, asId, NewId: asId != oldId, DeletedDocTypes.MarkerTtl);
        return new DocumentWrite(
            deletedId,
            DeletedDocTypes.Marker,
            PostgresDeletedRecipeDocuments.Json(marker),
            ExpiresAt: clock.GetUtcNow().AddSeconds(DeletedDocTypes.MarkerTtl));
    }

    /// <summary>The recipe as it was, also the fields this version does not know, under the given id.</summary>
    private static (StoredDocument<Recipe> Recipe, DocumentWrite Document) RecipeAs(string id, JsonElement kept)
    {
        var content = JsonObject.Create(kept) ?? throw new InvalidDataException("PostgreSQL holds a deleted recipe without its content.");
        content["id"] = id;
        var recipe = StoredDocument<Recipe>.Read(JsonSerializer.SerializeToElement(content));
        return (
            recipe,
            new DocumentWrite(id, DocumentTypes.Recipe, PostgresDeletedRecipeDocuments.Json(content), SortKey: recipe.Value.UpdatedAt));
    }
}
