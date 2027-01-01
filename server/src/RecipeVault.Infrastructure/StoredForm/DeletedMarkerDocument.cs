namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>
/// What a restore leaves under the header's id: the id the recipe has now, and whether that is a new one.
/// </summary>
internal sealed record DeletedMarkerDocument(string Id, string UserId, string DocType, string RecipeId, bool NewId, int Ttl) : IStoredBlank
{
    /// <summary>An id that no recipe has, so a marker without its fields answers "not found".</summary>
    public static object Blank => new DeletedMarkerDocument(
        Id: "", UserId: "", DocType: "", RecipeId: "", NewId: false, Ttl: DeletedDocTypes.MarkerTtl);
}
