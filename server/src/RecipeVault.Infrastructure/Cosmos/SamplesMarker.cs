namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The "samples added" marker: one document per user, in the user's own partition so it commits
/// in the same transactional batch as the samples. It has a <c>docType</c> (recipes do not), which
/// is how the list query leaves it out. Its fixed id cannot collide with a recipe, whose ids are
/// server-generated GUIDs or "seed-..." sample ids; the repository still treats the id as
/// reserved, so no recipe route can read, change or delete the marker.
/// </summary>
internal sealed record SamplesMarker(string Id, string UserId, string DocType, string SeededAt)
{
    public const string MarkerId = "samples-marker";

    public const string MarkerDocType = "samples-marker";

    public static SamplesMarker For(string userId, string seededAt) => new(MarkerId, userId, MarkerDocType, seededAt);

    /// <summary>
    /// True for the marker's id, which no recipe operation may touch, whatever follows it: matched by
    /// its start, as the other reserved ids are (<see cref="ReservedIds"/>).
    /// </summary>
    public static bool IsReserved(string id) => id.StartsWith(MarkerId, StringComparison.Ordinal);
}
