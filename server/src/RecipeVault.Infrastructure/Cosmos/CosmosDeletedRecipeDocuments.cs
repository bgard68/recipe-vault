using System.Text.Json;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The kinds of document <see cref="CosmosDeletedRecipeStore"/> keeps, and for how long. Cosmos DB counts
/// a <c>ttl</c> from the last write, so none of these documents is ever rewritten to change a field.
/// </summary>
internal static class DeletedDocTypes
{
    public const string Header = "deleted-recipe";

    public const string Body = "deleted-body";

    public const string Photo = "deleted-photo";

    public const string Marker = "deleted-restored";

    /// <summary>30 days, in seconds.</summary>
    public const int KeptTtl = 2_592_000;

    /// <summary>24 hours, in seconds: how long the same restore again gets the same answer.</summary>
    public const int MarkerTtl = 86_400;
}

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

/// <summary>The recipe's document as it was, also the fields this version does not know, without what Cosmos DB adds.</summary>
internal sealed record DeletedBodyDocument(string Id, string UserId, string DocType, JsonElement Recipe, int Ttl) : IStoredBlank
{
    public static object Blank => new DeletedBodyDocument(
        Id: "", UserId: "", DocType: "", Recipe: JsonSerializer.SerializeToElement(new Dictionary<string, string>()), Ttl: DeletedDocTypes.KeptTtl);
}

/// <summary>The recipe's picture. <see cref="Data"/> is base64 in the JSON, as in <see cref="PhotoDocument"/>.</summary>
internal sealed record DeletedPhotoDocument(string Id, string UserId, string DocType, string Hash, byte[] Data, int Ttl) : IStoredBlank
{
    public static object Blank => new DeletedPhotoDocument(Id: "", UserId: "", DocType: "", Hash: "", Data: [], Ttl: DeletedDocTypes.KeptTtl);
}

/// <summary>
/// What a restore leaves under the header's id: the id the recipe has now, and whether that is a new one.
/// </summary>
internal sealed record DeletedMarkerDocument(string Id, string UserId, string DocType, string RecipeId, bool NewId, int Ttl) : IStoredBlank
{
    /// <summary>An id that no recipe has, so a marker without its fields answers "not found".</summary>
    public static object Blank => new DeletedMarkerDocument(
        Id: "", UserId: "", DocType: "", RecipeId: "", NewId: false, Ttl: DeletedDocTypes.MarkerTtl);
}
