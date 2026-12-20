using RecipeVault.Application.Idempotency;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Ids of the documents that share a user's partition with the recipes but are not recipes: the
/// "samples added" marker (<see cref="SamplesMarker"/>) and the Idempotency-Key records
/// (<see cref="IdempotencyKey.RecordIdPrefix"/>). The repository treats them as reserved, so no
/// recipe route can read, change or delete one; recipe ids (server-generated GUIDs, or "seed-..."
/// sample ids) never take either form.
/// </summary>
internal static class ReservedIds
{
    public static bool IsReserved(string id) =>
        SamplesMarker.IsReserved(id) || id.StartsWith(IdempotencyKey.RecordIdPrefix, StringComparison.Ordinal);
}
