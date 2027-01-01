using System.Text.Json;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The documents a deleted recipe is kept as, in the form and under the ids they have in Cosmos DB too: the
/// header, the recipe as it was, and its picture, whose bytes are in the <c>data</c> column as every
/// picture's are. After a restore there is a marker in the header's place.
/// </summary>
internal static class PostgresDeletedRecipeDocuments
{
    private const int HashLength = 64;
    private const string BodySuffix = "-body";
    private const string PhotoSuffix = "-photo";

    public static string BodyId(string deletedId) => deletedId + BodySuffix;

    public static string PhotoId(string deletedId) => deletedId + PhotoSuffix;

    /// <summary>The ids of everything one deleted recipe can have, the header first in the order of ids too.</summary>
    public static string[] AllIds(string deletedId) => [deletedId, BodyId(deletedId), PhotoId(deletedId)];

    /// <summary>The header's id, and not that of a body or a picture.</summary>
    public static bool IsDeletedId(string id) =>
        id.Length == DeletedRecipe.IdPrefix.Length + HashLength
        && id.StartsWith(DeletedRecipe.IdPrefix, StringComparison.Ordinal)
        && id.AsSpan(DeletedRecipe.IdPrefix.Length).IndexOfAnyExcept("0123456789abcdef") < 0;

    /// <summary>The id of the deleted recipe that a document of any of the four kinds belongs to.</summary>
    public static string DeletedIdOf(DocumentRow row) => row.DocType switch
    {
        DeletedDocTypes.Body when row.Id.EndsWith(BodySuffix, StringComparison.Ordinal) => row.Id[..^BodySuffix.Length],
        DeletedDocTypes.Photo when row.Id.EndsWith(PhotoSuffix, StringComparison.Ordinal) => row.Id[..^PhotoSuffix.Length],
        _ => row.Id,
    };

    public static bool IsMarker(DocumentRow row) => string.Equals(row.DocType, DeletedDocTypes.Marker, StringComparison.Ordinal);

    public static T Parse<T>(DocumentRow row)
        where T : class =>
        JsonSerializer.Deserialize<StoredDocument<T>>(row.Body, RecipeJson.Options)?.Value
        ?? throw new InvalidDataException("PostgreSQL returned an empty document of a deleted recipe.");

    public static string Json<T>(T document) => JsonSerializer.Serialize(document, RecipeJson.Options);

    public static DeletedRecipe EntryOf(DeletedHeaderDocument header) =>
        new(header.Id, header.RecipeId, header.Title, header.DeletedAt, header.Bytes);
}

/// <summary>A kept picture's own document. Cosmos DB has the picture in it too, as base64.</summary>
internal sealed record DeletedPhotoRecord(string Id, string UserId, string DocType, string Hash, int Ttl) : IStoredBlank
{
    public static object Blank => new DeletedPhotoRecord(Id: "", UserId: "", DocType: "", Hash: "", Ttl: DeletedDocTypes.KeptTtl);
}
