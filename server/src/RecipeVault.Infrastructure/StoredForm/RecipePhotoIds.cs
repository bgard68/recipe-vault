using System.Security.Cryptography;
using System.Text;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>The ids and the <c>docType</c> of the users' own pictures.</summary>
internal static class RecipePhotoIds
{
    /// <summary>Start of the id of every picture's document; no recipe id can start with it.</summary>
    public const string RecordIdPrefix = "photo-";

    public const string PhotoDocType = "photo";

    /// <summary>
    /// The picture's document id: a hash of the recipe id, because the recipe id comes from the
    /// request's path and may hold characters, or a length, that a document id cannot.
    /// </summary>
    public static string RecordId(string recipeId) =>
        RecordIdPrefix + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(recipeId)));
}
