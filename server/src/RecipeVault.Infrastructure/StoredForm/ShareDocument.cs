namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>The owner's share record as stored, in the owner's partition.</summary>
internal sealed record ShareDocument(
    string Id,
    string UserId,
    string DocType,
    string RecipeId,
    string TokenHash,
    string RecipeCreatedAt) : IStoredBlank
{
    public const string ShareDocType = "share";

    /// <summary>Matches no link and no recipe, so a record without its field opens nothing.</summary>
    public static object Blank => new ShareDocument(Id: "", UserId: "", DocType: "", RecipeId: "", TokenHash: "", RecipeCreatedAt: "");
}
