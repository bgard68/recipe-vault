using System.Security.Cryptography;
using System.Text;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>The ids of the share records and of the lookups.</summary>
internal static class ShareIds
{
    /// <summary>Start of the id of every share document; no recipe id can start with it.</summary>
    public const string RecordIdPrefix = "share-";

    /// <summary>The one id used in every lookup partition. Not hex, so never a share record's id.</summary>
    public const string LookupId = RecordIdPrefix + "lookup";

    /// <summary>
    /// The share record's id: a hash of the recipe id, because the recipe id comes from the request's
    /// path and may hold characters, or a length, that a document id cannot.
    /// </summary>
    public static string RecordId(string recipeId) =>
        RecordIdPrefix + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(recipeId)));
}
