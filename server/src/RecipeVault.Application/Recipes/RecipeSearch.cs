using System.Text.RegularExpressions;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// The list's search (<c>GET /api/recipes?q=</c>). It reads <c>#tag</c> as the web app's search box
/// does (<c>parseSearch</c> in <c>src/utils/recipeFilters.ts</c>). Unlike the app, which looks for
/// each word, it takes the rest as one phrase:
/// <list type="bullet">
/// <item><c>#word</c> at the start or after whitespace is a tag filter: the recipe must have a tag
/// equal to <c>word</c>, case-insensitively and whole (<c>#veg</c> does not match <c>vegan</c>).
/// One leading <c>#</c> on a stored tag is ignored, so <c>#vegan</c> finds a tag saved as
/// <c>vegan</c> or as <c>#vegan</c>.</item>
/// <item><c>#"two words"</c> is a tag filter for a tag with a space in it. Without its closing
/// quote it runs to the end of the search (<c>#"gluten free</c> is the tag "gluten free").</item>
/// <item>A bare <c>#</c>, or <c>#""</c>, is ignored. A <c>#</c> inside a word (<c>c#</c>) is
/// ordinary text.</item>
/// <item>Several tag filters must all match.</item>
/// <item>The rest of the search, trimmed, is one phrase matched case-insensitively as a substring
/// of the title, description, a tag or an ingredient's item.</item>
/// </list>
/// </summary>
public sealed partial record RecipeSearch(IReadOnlyList<string> Tags, string Text)
{
    public static RecipeSearch None { get; } = new([], string.Empty);

    /// <summary>No tag filter and no phrase: every recipe matches.</summary>
    public bool IsEmpty => Tags.Count == 0 && Text.Length == 0;

    /// <summary>Splits a search into its tag filters and the phrase left once they are taken out.</summary>
    public static RecipeSearch Parse(string? search)
    {
        if (string.IsNullOrEmpty(search))
        {
            return None;
        }

        var tags = new List<string>();
        var text = TagPattern().Replace(search.ToLowerInvariant(), match =>
        {
            var tag = match.Groups["quoted"].Success ? match.Groups["quoted"].Value.Trim() : match.Groups["word"].Value;
            if (tag.Length > 0)
            {
                tags.Add(tag);
            }

            // Keep the whitespace before the tag, as the web app does.
            return match.Groups["lead"].Value;
        });

        return new RecipeSearch(tags, text.Trim());
    }

    /// <summary>Whether the recipe has every tag and contains the phrase (an empty phrase matches all).</summary>
    public bool Matches(Recipe recipe)
    {
        if (Tags.Count > 0)
        {
            var own = recipe.Tags.Select(NormalizedTag).ToHashSet(StringComparer.Ordinal);
            if (!Tags.All(own.Contains))
            {
                return false;
            }
        }

        return Text.Length == 0 ||
            Contains(recipe.Title) ||
            Contains(recipe.Description) ||
            recipe.Tags.Any(Contains) ||
            recipe.Ingredients.Any(i => Contains(i.Item));
    }

    /// <summary>A stored tag as a tag filter compares it: trimmed, lower-cased, one leading '#' dropped.</summary>
    private static string NormalizedTag(string tag)
    {
        var normalized = tag.Trim().ToLowerInvariant();
        return normalized.StartsWith('#') ? normalized[1..] : normalized;
    }

    private bool Contains(string field) =>
        field.ToLowerInvariant().Contains(Text, StringComparison.Ordinal);

    // (^|\s)#("quoted"|word), the web app's TAG_PATTERN: a quote left open runs to the end. Linear: no
    // nested quantifiers, and each alternative is anchored by a literal '#'.
    [GeneratedRegex("""(?<lead>^|\s)#(?:"(?<quoted>[^"]*)(?:"|$)|(?<word>\S*))""", RegexOptions.CultureInvariant)]
    private static partial Regex TagPattern();
}
