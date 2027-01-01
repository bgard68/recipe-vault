using System.Globalization;

namespace RecipeVault.Restore;

/// <summary>What the tool shows that somebody else wrote, and how it understands a yes.</summary>
internal static class ConsoleText
{
    /// <summary>Only the whole word, so that nothing is deleted or restored by a slip.</summary>
    public static bool IsYes(string? answer) => string.Equals(answer?.Trim(), "yes", StringComparison.OrdinalIgnoreCase);

    public static string NameOf(string path) => Plain(Path.GetFileName(path));

    /// <summary>Whoever chose the name may have put characters in it that steer the console.</summary>
    public static string Plain(string text) => string.Concat(text.Select(
        character => char.IsControl(character) || char.GetUnicodeCategory(character) == UnicodeCategory.Format ? '?' : character));
}
