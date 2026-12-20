using Microsoft.Extensions.Primitives;

namespace RecipeVault.WebApi.Http;

/// <summary>What a request's <c>If-Match</c> header asks for.</summary>
internal enum IfMatchKind
{
    /// <summary>No <c>If-Match</c>: an unconditional request, handled as before.</summary>
    Absent,

    /// <summary><c>If-Match: *</c>: "the recipe exists".</summary>
    Any,

    /// <summary>One entity tag, in <see cref="IfMatch.Tag"/>.</summary>
    Tag,

    /// <summary>Anything else: answered with 400 before the request goes further.</summary>
    Malformed,
}

/// <summary>A parsed <c>If-Match</c> header. <see cref="Tag"/> is set only for <see cref="IfMatchKind.Tag"/>.</summary>
internal readonly record struct IfMatch(IfMatchKind Kind, string? Tag);

/// <summary>
/// HTTP entity tags (RFC 9110 section 8.8.3) for the recipe API: the <c>ETag</c> a response
/// carries and the <c>If-Match</c> a write may send. Only what the API accepts is parsed: one
/// entity tag or <c>*</c>, at most <see cref="MaxLength"/> characters. A list of tags, a repeated
/// header, an unquoted value or a character outside the RFC's <c>etagc</c> set is malformed. A
/// weak tag (<c>W/"..."</c>) is well-formed but never matches, because <c>If-Match</c> uses the
/// strong comparison and every tag this API issues is strong.
/// </summary>
internal static class EntityTag
{
    /// <summary>Longest <c>If-Match</c> accepted. Issued tags are under 70 characters.</summary>
    public const int MaxLength = 256;

    public const string MalformedIfMatchMessage = "If-Match must be one quoted entity tag or *.";

    private const string WeakPrefix = "W/";

    public static IfMatch ParseIfMatch(StringValues values)
    {
        if (values.Count == 0)
        {
            return new IfMatch(IfMatchKind.Absent, null);
        }

        if (values.Count > 1)
        {
            return new IfMatch(IfMatchKind.Malformed, null);
        }

        var value = (values[0] ?? string.Empty).Trim(' ', '\t');
        if (value.Length > MaxLength)
        {
            return new IfMatch(IfMatchKind.Malformed, null);
        }

        if (value == "*")
        {
            return new IfMatch(IfMatchKind.Any, null);
        }

        var opaque = value.StartsWith(WeakPrefix, StringComparison.Ordinal) ? value[WeakPrefix.Length..] : value;
        return IsOpaqueTag(opaque) ? new IfMatch(IfMatchKind.Tag, value) : new IfMatch(IfMatchKind.Malformed, null);
    }

    /// <summary>
    /// The <c>ETag</c> header value for a store version. Stores issue strong, quoted tags; anything
    /// else is a store bug and throws rather than sending a header a client could not echo back.
    /// </summary>
    public static string FromVersion(string version) =>
        IsOpaqueTag(version)
            ? version
            : throw new InvalidOperationException("The recipe store returned a version that is not a strong entity tag.");

    /// <summary><c>opaque-tag = DQUOTE *etagc DQUOTE</c>, <c>etagc = %x21 / %x23-7E</c> (obs-text refused).</summary>
    private static bool IsOpaqueTag(string value)
    {
        if (value.Length < 2 || value[0] != '"' || value[^1] != '"')
        {
            return false;
        }

        foreach (var c in value.AsSpan(1, value.Length - 2))
        {
            if (c != '\x21' && (c < '\x23' || c > '\x7E'))
            {
                return false;
            }
        }

        return true;
    }
}
