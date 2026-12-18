using System.Diagnostics.CodeAnalysis;

namespace RecipeVault.Domain.Recipes;

/// <summary>
/// Validation for the optional link fields (imageUrl, sourceUrl). The API refuses
/// <c>javascript:</c>, <c>data:</c> and every other scheme instead of storing them for some
/// client to render.
/// </summary>
public static class RecipeLink
{
    /// <summary>
    /// <paramref name="value"/> null: keep <paramref name="existing"/> (field not sent).
    /// Blank: cleared. Otherwise it must be an absolute http(s) URL of at most
    /// <see cref="RecipeRules.MaxUrlLength"/> characters; it is returned normalized.
    /// </summary>
    public static bool TryNormalize(
        string? value,
        string field,
        string? existing,
        out string? normalized,
        [NotNullWhen(false)] out string? error)
    {
        normalized = existing;
        error = null;
        if (value is null)
        {
            return true;
        }

        var trimmed = value.Trim();
        if (trimmed.Length == 0)
        {
            normalized = null;
            return true;
        }

        if (trimmed.Length > RecipeRules.MaxUrlLength)
        {
            error = $"{field} must be at most {RecipeRules.MaxUrlLength} characters.";
            return false;
        }

        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            error = $"{field} must be an http(s) URL.";
            return false;
        }

        normalized = uri.AbsoluteUri;
        return true;
    }
}
