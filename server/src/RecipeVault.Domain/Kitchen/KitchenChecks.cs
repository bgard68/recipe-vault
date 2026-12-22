namespace RecipeVault.Domain.Kitchen;

/// <summary>
/// The checks the meal plan and the shopping list share. Each returns the message to show the
/// caller, or null when the value is fine. A message names the field and the limit, never the value.
/// </summary>
internal static class KitchenChecks
{
    /// <summary>1 to <see cref="KitchenRules.MaxIdLength"/> characters of A-Z, a-z, 0-9, '_' and '-'.</summary>
    public static string? Id(string? id, string field) =>
        id is { Length: > 0 and <= KitchenRules.MaxIdLength } && id.All(IsIdCharacter)
            ? null
            : $"{field} must be 1 to {KitchenRules.MaxIdLength} letters, digits, hyphens or underscores.";

    /// <summary>As <see cref="Id"/>, and not in <paramref name="seen"/>, which it is added to.</summary>
    public static string? UniqueId(string? id, string field, HashSet<string> seen) =>
        Id(id, field) ?? (seen.Add(id!) ? null : $"{field} is used more than once.");

    /// <summary>Text of at most <paramref name="max"/> characters once trimmed, as a recipe's is (<c>RecipeBuilder</c>).</summary>
    public static string? Text(string? value, string field, int max)
    {
        if (value is null)
        {
            return $"{field} must be text.";
        }

        return value.Trim().Length > max ? $"{field} must be at most {max} characters." : null;
    }

    private static bool IsIdCharacter(char c) => char.IsAsciiLetterOrDigit(c) || c is '-' or '_';
}
