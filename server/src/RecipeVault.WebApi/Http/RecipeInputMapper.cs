using System.Globalization;
using System.Text.Json;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// Maps a loosely typed JSON body onto <see cref="RecipeInput"/> with the same tolerance as the
/// original JavaScript API, which read fields with <c>typeof</c> checks rather than a schema:
/// a field of the wrong type counts as "not sent", numbers may arrive as strings, and a
/// non-object body is simply empty input. Property names are case-sensitive, as in JavaScript.
/// </summary>
internal static class RecipeInputMapper
{
    /// <summary>For create/update: anything but an object is treated as an empty input.</summary>
    public static RecipeInput FromBody(JsonElement body) =>
        body.ValueKind == JsonValueKind.Object ? FromObject(body) : RecipeInput.Empty;

    /// <summary>For import: a non-object entry is null and is skipped.</summary>
    public static RecipeInput? FromImportEntry(JsonElement entry) =>
        entry.ValueKind == JsonValueKind.Object ? FromObject(entry) : null;

    private static RecipeInput FromObject(JsonElement o) => new(
        Title: String(o, "title"),
        Description: String(o, "description"),
        Category: String(o, "category"),
        Difficulty: String(o, "difficulty"),
        PrepTime: Number(o, "prepTime"),
        CookTime: Number(o, "cookTime"),
        Servings: Number(o, "servings"),
        Rating: Number(o, "rating"),
        Favorite: Boolean(o, "favorite"),
        Tags: StringList(o, "tags"),
        Ingredients: Ingredients(o),
        Steps: StringList(o, "steps"),
        Notes: String(o, "notes"),
        ImageUrl: String(o, "imageUrl"),
        SourceUrl: String(o, "sourceUrl"));

    private static string? String(JsonElement o, string name) =>
        o.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static bool? Boolean(JsonElement o, string name) =>
        o.TryGetProperty(name, out var value) && value.ValueKind is JsonValueKind.True or JsonValueKind.False
            ? value.GetBoolean()
            : null;

    /// <summary>
    /// JavaScript's <c>Number(value)</c> for the cases that matter: null is 0, booleans are 0/1,
    /// numeric strings parse (blank is 0). Anything else is null, which keeps the default.
    /// A non-finite result ("NaN", "Infinity", "-Infinity", or a value too large for a double,
    /// such as 1e999, as a string or a JSON number) is null too: the builder treats a non-finite
    /// number exactly like a missing one (<see cref="NumberRange.Normalize"/>), so nothing stored
    /// changes, and a non-finite double must never reach the Idempotency-Key request hash, whose
    /// JSON serializer throws on one.
    /// </summary>
    private static double? Number(JsonElement o, string name)
    {
        if (!o.TryGetProperty(name, out var value))
        {
            return null;
        }

        var number = value.ValueKind switch
        {
            JsonValueKind.Number => value.TryGetDouble(out var parsed) ? parsed : (double?)null,
            JsonValueKind.String => ParseNumber(value.GetString()!),
            JsonValueKind.Null or JsonValueKind.False => 0,
            JsonValueKind.True => 1,
            _ => null,
        };
        return number is { } finite && double.IsFinite(finite) ? finite : null;
    }

    private static double? ParseNumber(string text)
    {
        var trimmed = text.Trim();
        if (trimmed.Length == 0)
        {
            return 0;
        }

        return double.TryParse(trimmed, NumberStyles.Float, CultureInfo.InvariantCulture, out var number) ? number : null;
    }

    /// <summary>An array keeps its strings; non-string entries become blank and are dropped later.</summary>
    private static List<string>? StringList(JsonElement o, string name)
    {
        if (!o.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        return value.EnumerateArray()
            .Select(e => e.ValueKind == JsonValueKind.String ? e.GetString()! : string.Empty)
            .ToList();
    }

    /// <summary>
    /// An array maps entry by entry. A missing or falsy value (null, false, 0, "") is "not sent";
    /// any other non-array value clears the list, as the original API's truthiness check did.
    /// </summary>
    private static List<IngredientInput>? Ingredients(JsonElement o)
    {
        if (!o.TryGetProperty("ingredients", out var value) || IsFalsy(value))
        {
            return null;
        }

        if (value.ValueKind != JsonValueKind.Array)
        {
            return [];
        }

        return value.EnumerateArray()
            .Select(e => e.ValueKind == JsonValueKind.Object
                ? new IngredientInput(String(e, "id"), String(e, "amount"), String(e, "unit"), IngredientItem(e))
                : new IngredientInput(null, null, null, null))
            .ToList();
    }

    /// <summary>
    /// The ingredient's text: <c>item</c>, or <c>name</c> when <c>item</c> is missing or blank.
    /// Recipe files from other apps commonly use <c>name</c>; reading only <c>item</c> made an
    /// import silently drop every such ingredient.
    /// </summary>
    private static string? IngredientItem(JsonElement ingredient) =>
        String(ingredient, "item") is { } item && !string.IsNullOrWhiteSpace(item) ? item : String(ingredient, "name");

    private static bool IsFalsy(JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.Null or JsonValueKind.False or JsonValueKind.Undefined => true,
        JsonValueKind.String => value.GetString()!.Length == 0,
        JsonValueKind.Number => value.TryGetDouble(out var number) && (number == 0 || double.IsNaN(number)),
        _ => false,
    };
}
