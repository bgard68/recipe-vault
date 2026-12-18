using System.Security.Cryptography;
using System.Text.Json;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure;

/// <summary>
/// An optimistic-concurrency version for stores without ETags: a hash of the recipe as stored.
/// Any change to any field (including <c>updatedAt</c>) changes it; identical content gives the
/// same version, which is harmless because replacing identical content loses nothing.
/// </summary>
public static class RecipeContentVersion
{
    public static string Of(Recipe recipe) =>
        Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(recipe, RecipeJson.Options)));
}
