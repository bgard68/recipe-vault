namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>A deleted recipe as the list shows it, small, so that no list or eviction reads a recipe.</summary>
internal sealed record DeletedHeaderDocument(
    string Id,
    string UserId,
    string DocType,
    string RecipeId,
    string Title,
    string DeletedAt,
    long Bytes,
    string? PhotoHash,
    int Ttl) : IStoredBlank
{
    /// <summary>Without its date it reads as the oldest, so it is the first to be removed.</summary>
    public static object Blank => new DeletedHeaderDocument(
        Id: "", UserId: "", DocType: "", RecipeId: "", Title: "Untitled recipe", DeletedAt: "1970-01-01T00:00:00.000Z", Bytes: 0, PhotoHash: null, Ttl: DeletedDocTypes.KeptTtl);
}
