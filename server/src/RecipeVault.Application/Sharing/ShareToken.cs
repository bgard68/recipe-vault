using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;

namespace RecipeVault.Application.Sharing;

/// <summary>
/// The secret in a shared link: 32 random bytes as 43 base64url characters. Whoever holds it can
/// read the recipe, so it is given to the owner once and never stored, logged or put in an
/// exception; only its SHA-256 hash is kept. A plain hash is enough (no salt, no slow hash),
/// because 256 random bits cannot be guessed or looked up in a table.
/// </summary>
public static class ShareToken
{
    /// <summary>32 bytes in base64url without padding.</summary>
    public const int Length = 43;

    private const int RandomBytes = 32;

    public static string New() => Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(RandomBytes));

    /// <summary>Exactly 43 base64url characters; checked before anything is read from the store.</summary>
    public static bool IsWellFormed(string? token) =>
        token is { Length: Length } && token.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_');

    /// <summary>
    /// The lower-case hex SHA-256 of the token's text. Of the text rather than the bytes it encodes,
    /// so a token has one spelling: another last character that decodes to the same bytes is another hash.
    /// </summary>
    public static string Hash(string token) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(token)));

    /// <summary>Compares two hashes in constant time.</summary>
    public static bool HashesMatch(string left, string right) =>
        CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(left), Encoding.UTF8.GetBytes(right));
}
