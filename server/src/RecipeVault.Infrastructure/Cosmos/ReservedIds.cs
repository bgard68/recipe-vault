using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Idempotency;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Ids of the documents that share a user's partition with the recipes but are not recipes: the
/// "samples added" marker (<see cref="SamplesMarker"/>), the Idempotency-Key records
/// (<see cref="IdempotencyKey.RecordIdPrefix"/>), the meal plan and shopping list
/// (<see cref="UserDocumentRecord.IdPrefix"/>), the share records and lookups
/// (<see cref="CosmosRecipeShareStore.RecordIdPrefix"/>), the users' own pictures
/// (<see cref="CosmosRecipePhotoStore.RecordIdPrefix"/>), and the deleted recipes that are still kept
/// (<see cref="DeletedRecipe.IdPrefix"/>). The publications
/// (<see cref="CosmosPublicationStore.RecordIdPrefix"/>) have a partition of their own, but no recipe
/// route may touch one there either. The repository treats them as reserved, so no
/// recipe route can read, change or delete one; recipe ids (server-generated GUIDs, or "seed-..."
/// sample ids) never take any of these forms.
/// </summary>
internal static class ReservedIds
{
    public static bool IsReserved(string id) =>
        SamplesMarker.IsReserved(id) || id.StartsWith(IdempotencyKey.RecordIdPrefix, StringComparison.Ordinal)
        || UserDocumentRecord.IsReserved(id)
        || id.StartsWith(CosmosRecipeShareStore.RecordIdPrefix, StringComparison.Ordinal)
        || id.StartsWith(CosmosRecipePhotoStore.RecordIdPrefix, StringComparison.Ordinal)
        || id.StartsWith(CosmosPublicationStore.RecordIdPrefix, StringComparison.Ordinal)
        || id.StartsWith(DeletedRecipe.IdPrefix, StringComparison.Ordinal);
}
