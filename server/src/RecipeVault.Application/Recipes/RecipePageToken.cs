using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Unicode;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// The opaque <c>continuationToken</c> of the paged recipe list: the store's own token wrapped
/// with a fingerprint of the user and the filters it was issued for, as
/// <c>p1.&lt;fingerprint&gt;.&lt;store token, base64url&gt;</c>. A token sent back is untrusted
/// input: it is accepted only if it is short, well formed, and was issued for the same user and
/// the same filters, so a token from another account or another search is refused (400) rather
/// than mixed in. The store still scopes every read to the signed-in user's partition, so even a
/// hand-made token cannot reach another user's recipes; the fingerprint only makes the refusal
/// early and clear. It is a hash, not a signature, and holds no user id.
/// </summary>
public static class RecipePageToken
{
    /// <summary>
    /// Longest token accepted, and handed out. A Cosmos DB store token measured on the emulator is
    /// under 200 characters, about 250 wrapped (CosmosRecipePagesTests asserts it stays under a
    /// quarter of this); a longer one is not truncated but refused (<see cref="TryWrap"/>).
    /// </summary>
    public const int MaxLength = 2048;

    private const string Prefix = "p1";

    private const int FingerprintBytes = 12;

    /// <summary>The token to hand the client for <paramref name="storeToken"/>; throws when it would be over <see cref="MaxLength"/>.</summary>
    public static string Wrap(string storeToken, string userId, RecipeQuery query) =>
        TryWrap(storeToken, userId, query)
        ?? throw new InvalidOperationException("The store issued a continuation token too long to hand to a client.");

    /// <summary>The token to hand the client for <paramref name="storeToken"/>, or null when it would be over <see cref="MaxLength"/>.</summary>
    public static string? TryWrap(string storeToken, string userId, RecipeQuery query)
    {
        var token = $"{Prefix}.{Fingerprint(userId, query)}.{Base64Url.EncodeToString(Encoding.UTF8.GetBytes(storeToken))}";
        return token.Length <= MaxLength ? token : null;
    }

    /// <summary>
    /// The store token inside <paramref name="token"/>, or null when it is malformed, too long, or
    /// was issued for another user or other filters.
    /// </summary>
    public static string? Unwrap(string token, string userId, RecipeQuery query)
    {
        if (token.Length > MaxLength || !token.All(IsTokenCharacter))
        {
            return null;
        }

        var parts = token.Split('.');
        if (parts is not [Prefix, var fingerprint, var payload]
            || payload.Length == 0
            || !string.Equals(fingerprint, Fingerprint(userId, query), StringComparison.Ordinal)
            || !Base64Url.IsValid(payload))
        {
            return null;
        }

        var bytes = Base64Url.DecodeFromChars(payload);
        return Utf8.IsValid(bytes) ? Encoding.UTF8.GetString(bytes) : null;
    }

    /// <summary>The filters as the list applies them: trimmed, "All" meaning no category, search case-folded.</summary>
    private static string Fingerprint(string userId, RecipeQuery query)
    {
        var category = query.Category?.Trim() is { Length: > 0 } c && c != "All" ? c : string.Empty;
        var search = query.Search?.Trim().ToLowerInvariant() ?? string.Empty;
        var parts = JsonSerializer.SerializeToUtf8Bytes(new[] { "recipe-page", userId, category, query.FavoritesOnly ? "1" : "0", search });
        return Base64Url.EncodeToString(SHA256.HashData(parts).AsSpan(0, FingerprintBytes));
    }

    private static bool IsTokenCharacter(char c) => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.';
}
