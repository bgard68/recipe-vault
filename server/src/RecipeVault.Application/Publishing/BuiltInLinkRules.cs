using RecipeVault.Domain.Photos;

namespace RecipeVault.Application.Publishing;

/// <summary>
/// What a request to change links may hold. The server does not know the recipes that only the demo has, so
/// an id of the right form that no recipe has is stored and does nothing.
/// </summary>
public static class BuiltInLinkRules
{
    /// <summary>Most links there can be, and most changes in one request.</summary>
    public const int MaxLinks = 100;

    public const int MaxKeepBoth = 20;
    public const int MaxRecipeIdLength = 100;

    /// <summary>After <see cref="BuiltInIdPrefix"/>.</summary>
    private const int MaxNameLength = 60;

    private const string BuiltInIdPrefix = "seed-";

    public static readonly string InvalidChangesMessage =
        $"Expected {{ \"changes\": [ 1 to {MaxLinks} changes ] }}, each with a \"builtInId\" that no other has and, if wanted, "
        + "\"recipeId\": a recipe's id or null, \"hidden\": true or false, \"copiedPhoto\": the photo's hash, "
        + $"\"keepBoth\": up to {MaxKeepBoth} ids of recipes.";

    public static readonly string TooManyLinksMessage = $"There can be up to {MaxLinks} of the app's recipes here.";

    public static readonly string TooManyKeptMessage =
        $"You can keep up to {MaxKeepBoth} recipes of your own beside one of the app's.";

    /// <summary>The id of a recipe that comes with the app. Not that of a public recipe, which starts the same.</summary>
    public static bool IsBuiltInId(string id) =>
        id.StartsWith(BuiltInIdPrefix, StringComparison.Ordinal)
        && !id.StartsWith(PublicRecipe.IdPrefix, StringComparison.Ordinal)
        && id.Length > BuiltInIdPrefix.Length
        && id.Length <= BuiltInIdPrefix.Length + MaxNameLength
        && id.All(c => c == '-' || char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c));

    public static bool AreValid(IReadOnlyList<BuiltInLinkChange> changes) =>
        changes.Count is > 0 and <= MaxLinks
        && changes.All(IsValid)
        && changes.Select(c => c.BuiltInId).Distinct(StringComparer.Ordinal).Count() == changes.Count;

    private static bool IsValid(BuiltInLinkChange change) =>
        IsBuiltInId(change.BuiltInId)
        && (change.RecipeId is null || (!change.Unlink && IsRecipeId(change.RecipeId)))
        && (change.CopiedPhoto is not { } hash || (hash.Length == JpegPhoto.HashLength && hash.All(char.IsAsciiHexDigitLower)))
        && change.KeepBoth.Count <= MaxKeepBoth
        && change.KeepBoth.All(IsRecipeId);

    private static bool IsRecipeId(string id) => id.Length is > 0 and <= MaxRecipeIdLength && !id.Any(char.IsControl);
}
