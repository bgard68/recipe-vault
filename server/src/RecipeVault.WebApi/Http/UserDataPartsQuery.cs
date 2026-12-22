using Microsoft.Extensions.Primitives;
using RecipeVault.Application.Account;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// The <c>parts</c> query value of "delete my data": a comma-separated set of names. Exact, because
/// a guess at what was meant could delete the wrong thing.
/// </summary>
internal static class UserDataPartsQuery
{
    public const string InvalidMessage = "parts must be one or more of recipes, mealPlan and shoppingList, separated by commas, each at most once.";

    private static readonly (string Name, UserDataParts Part)[] Known =
    [
        ("recipes", UserDataParts.Recipes),
        ("mealPlan", UserDataParts.MealPlan),
        ("shoppingList", UserDataParts.ShoppingList),
    ];

    /// <summary>The parts named, or null when a name is unknown, empty or repeated, or the value was sent more than once.</summary>
    public static UserDataParts? Parse(StringValues values)
    {
        if (values.Count != 1)
        {
            return null;
        }

        var parts = UserDataParts.None;
        foreach (var name in (values[0] ?? string.Empty).Split(','))
        {
            // No match gives (null, None): an unknown or empty name.
            var part = Array.Find(Known, k => string.Equals(k.Name, name, StringComparison.Ordinal)).Part;
            if (part == UserDataParts.None || parts.HasFlag(part))
            {
                return null;
            }

            parts |= part;
        }

        return parts;
    }

    /// <summary>The names of <paramref name="parts"/>, always in the same order.</summary>
    public static IReadOnlyList<string> Names(UserDataParts parts) =>
        Known.Where(k => parts.HasFlag(k.Part)).Select(k => k.Name).ToList();
}
