using System.Security.Cryptography;
using System.Text.Json;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure;

/// <summary>
/// An optimistic-concurrency version for stores without ETags: a hash of the recipe as stored.
/// Any change to any field (including <c>updatedAt</c>) changes it; identical content gives the
/// same version, which is harmless because replacing identical content loses nothing.
/// The version is quoted, like a Cosmos ETag, so it is a strong HTTP entity tag as it stands.
/// </summary>
public static class RecipeContentVersion
{
    public static string Of(Recipe recipe) => OfJson(JsonSerializer.SerializeToUtf8Bytes(recipe, RecipeJson.Options));

    /// <summary>As above, and a change to a field this version does not know changes it too.</summary>
    internal static string Of(StoredDocument<Recipe> recipe) => OfJson(JsonSerializer.SerializeToUtf8Bytes(recipe, RecipeJson.Options));

    private static string OfJson(byte[] json) => "\"" + Convert.ToHexString(SHA256.HashData(json)) + "\"";
}
