using System.Text.Json;
using RecipeVault.Domain.Kitchen;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// Maps a JSON body onto the meal plan's and the shopping list's input. A field that is missing or
/// of the wrong type is null, which the Domain rules refuse; a body without the list itself is null
/// as a whole. Unknown fields are left out. Property names are case-sensitive.
/// </summary>
internal static class KitchenInputMapper
{
    /// <summary>The entries of <c>{ "entries": [...] }</c>, or null for any other body.</summary>
    public static IReadOnlyList<MealPlanEntryInput>? MealPlan(JsonElement body) =>
        List(body, "entries", e => new MealPlanEntryInput(
            String(e, "id"),
            String(e, "date"),
            String(e, "recipeId"),
            String(e, "title"),
            Number(e, "servings")));

    /// <summary>The items of <c>{ "items": [...] }</c>, or null for any other body.</summary>
    public static IReadOnlyList<ShoppingItemInput>? ShoppingList(JsonElement body) =>
        List(body, "items", e => new ShoppingItemInput(
            String(e, "id"),
            String(e, "amount"),
            String(e, "unit"),
            String(e, "item"),
            Boolean(e, "checked"),
            List(e, "sources", Text)));

    private static List<T>? List<T>(JsonElement o, string name, Func<JsonElement, T> map) =>
        Property(o, name) is { ValueKind: JsonValueKind.Array } list ? list.EnumerateArray().Select(map).ToList() : null;

    private static string? String(JsonElement o, string name) => Property(o, name) is { } value ? Text(value) : null;

    private static string? Text(JsonElement value) => value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static double? Number(JsonElement o, string name) =>
        Property(o, name) is { ValueKind: JsonValueKind.Number } value && value.TryGetDouble(out var number) ? number : null;

    private static bool? Boolean(JsonElement o, string name) =>
        Property(o, name) is { ValueKind: JsonValueKind.True or JsonValueKind.False } value ? value.GetBoolean() : null;

    /// <summary>The named property, or null when it is missing or <paramref name="o"/> is not an object.</summary>
    private static JsonElement? Property(JsonElement o, string name) =>
        o.ValueKind == JsonValueKind.Object && o.TryGetProperty(name, out var value) ? value : null;
}
