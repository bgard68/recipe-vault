using System.Text.RegularExpressions;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// Makes a value that came from the request safe to put in a log entry. A caller controls the
/// request's path, so an encoded line break in it could otherwise start a fake log line (log
/// forging, CodeQL cs/log-forging). Every character that can break or disguise a line is
/// replaced with '_', so the entry still shows where something was removed.
/// </summary>
internal static partial class LogSafe
{
    // Cc: control characters, including CR, LF, tab and NEL (U+0085). Cf: format characters such
    // as the bidi overrides that make a line read differently from what it holds. Zl and Zp: the
    // Unicode line and paragraph separators, which some log viewers show as line breaks.
    [GeneratedRegex(@"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]")]
    private static partial Regex UnsafeCharacter();

    public static string Text(string? value) =>
        string.IsNullOrEmpty(value) ? string.Empty : UnsafeCharacter().Replace(value, "_");
}
