using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>The ids of the publications and of their pictures, and the <c>docType</c> of the pictures.</summary>
internal static class PublicationIds
{
    /// <summary>Start of the id of both documents; no recipe id can start with it.</summary>
    public const string RecordIdPrefix = "publication-";

    public const string PhotoDocType = "publication-photo";

    /// <summary>
    /// The document's id: a hash, because the recipe id comes from the request's path and may hold
    /// characters, or a length, that an id cannot. The length in front keeps the two parts apart.
    /// </summary>
    public static string RecordId(string ownerId, string recipeId) =>
        RecordIdPrefix + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(
            string.Create(CultureInfo.InvariantCulture, $"{ownerId.Length}:{ownerId}{recipeId}"))));

    /// <summary>The id of the picture of the publication with this id.</summary>
    public static string PhotoId(string recordId) => recordId + "-photo";
}
