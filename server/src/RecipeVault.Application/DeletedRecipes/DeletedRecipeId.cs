using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace RecipeVault.Application.DeletedRecipes;

/// <summary>The id of a deleted recipe: <see cref="DeletedRecipe.IdPrefix"/> and 64 lowercase hex digits, in every store.</summary>
internal static partial class DeletedRecipeId
{
    // \z, not $: '$' also matches before a final newline.
    [GeneratedRegex("^" + DeletedRecipe.IdPrefix + @"[0-9a-f]{64}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Format();

    public static bool IsValid(string? id) => id is not null && Format().IsMatch(id);

    /// <summary>
    /// The id a recipe gets when its old one is in use. Always the same for the same deleted recipe, so a
    /// restore that runs twice can never make two recipes. A version 8 (RFC 9562 "custom") GUID, as the ids
    /// of keyed creates are.
    /// </summary>
    public static string NewRecipeId(string deletedId)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(deletedId)).AsSpan(0, 16);
        bytes[6] = (byte)((bytes[6] & 0x0F) | 0x80);
        bytes[8] = (byte)((bytes[8] & 0x3F) | 0x80);
        return new Guid(bytes, bigEndian: true).ToString();
    }
}
