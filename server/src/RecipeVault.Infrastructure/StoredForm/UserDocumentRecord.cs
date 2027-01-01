namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>A per-user document as stored: the user's own content sits under <c>content</c>.</summary>
internal sealed record UserDocumentRecord<T>(string Id, string UserId, string DocType, T Content)
    where T : class;

/// <summary>The ids and the <c>docType</c> of the per-user documents.</summary>
internal static class UserDocumentRecord
{
    /// <summary>Starts every document's id. No recipe id does: those are GUIDs or "seed-..." sample ids.</summary>
    public const string IdPrefix = "userdoc-";

    public const string UserDocumentDocType = "user-document";

    public static string IdFor(string kind) => IdPrefix + kind;

    /// <summary>True for any document's id, which no recipe operation may touch.</summary>
    public static bool IsReserved(string id) => id.StartsWith(IdPrefix, StringComparison.Ordinal);
}
