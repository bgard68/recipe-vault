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
    /// Blank: cleared. Otherwise it must be an absolute https URL of at most
    /// <see cref="RecipeRules.MaxUrlLength"/> characters; it is returned normalized. An http URL is
    /// accepted only when it normalizes to exactly <paramref name="existing"/> (a stored link resent
    /// unchanged).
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

        // New links must be https. An http link stored before that rule stays valid while it is
        // resent unchanged: the web form sends every field on each save, so refusing it would make
        // the recipe impossible to edit without first deleting its link.
        // Older data may hold the link as typed rather than normalized, so either form matches.
        if (uri.Scheme == Uri.UriSchemeHttp &&
            !string.Equals(uri.AbsoluteUri, existing, StringComparison.Ordinal) &&
            !string.Equals(trimmed, existing, StringComparison.Ordinal))
        {
            error = $"{field} must be an https URL.";
            return false;
        }

        normalized = uri.AbsoluteUri;
        return true;
    }
}
