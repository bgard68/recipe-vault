using System.Text.Json;
using System.Text.Json.Nodes;

namespace RecipeVault.Tests;

/// <summary>
/// Documents as other versions of the app left them, written by hand so that nothing in them comes
/// from this version's types: "newer" ones hold <see cref="Extra"/> at every level, a field this
/// version does not know; "older" ones are whole, for a test to take a field out of.
/// </summary>
internal static class StoredDocumentFixtures
{
    /// <summary>The name of the field only the newer version knows.</summary>
    public const string Extra = "fromNewerVersion";

    /// <summary>Text in every newer value, to look for in what a client gets.</summary>
    public const string Marker = "NEWER-ONLY";

    private const string ExtraValue = """{ "text": "NEWER-ONLY Crème <brûlée>", "list": [1, 2.5, null], "on": true }""";

    public static JsonObject NewerRecipe(string userId, string id) => Parse($$"""
        {
          "id": "{{id}}", "userId": "{{userId}}", "title": "Toast", "description": "Bread, heated.",
          "category": "Breakfast", "difficulty": "Easy", "prepTime": 1, "cookTime": 3, "servings": 2,
          "rating": 4, "favorite": false, "tags": ["quick"],
          "ingredients": [
            { "id": "i-1", "amount": "2", "unit": "slices", "item": "bread", "{{Extra}}": "NEWER-ONLY first" },
            { "id": "i-2", "amount": "1", "unit": "tsp", "item": "butter", "{{Extra}}": "NEWER-ONLY second" }
          ],
          "steps": ["Toast it."], "notes": "", "imageUrl": "https://example.com/toast.jpg",
          "createdAt": "2025-01-01T00:00:00.000Z", "updatedAt": "2025-01-02T00:00:00.000Z",
          "{{Extra}}": {{ExtraValue}}
        }
        """);

    /// <summary>A whole recipe of today's shape. An older one is this without some of its fields.</summary>
    public static JsonObject PlainRecipe(string userId, string id, params string[] without)
    {
        var recipe = NewerRecipe(userId, id);
        recipe.Remove(Extra);
        foreach (var ingredient in recipe["ingredients"]!.AsArray())
        {
            ingredient!.AsObject().Remove(Extra);
        }

        foreach (var field in without)
        {
            recipe.Remove(field);
        }

        return recipe;
    }

    public static JsonObject NewerPlan() => Parse($$"""
        {
          "entries": [
            { "id": "e-1", "date": "2026-12-24", "recipeId": "r-1", "title": "Soup", "servings": 4, "{{Extra}}": "NEWER-ONLY first" },
            { "id": "e-2", "date": "2026-12-25", "recipeId": "r-2", "title": "Goose", "servings": 6, "{{Extra}}": "NEWER-ONLY second" }
          ],
          "{{Extra}}": {{ExtraValue}}
        }
        """);

    public static JsonObject NewerList() => Parse($$"""
        {
          "items": [
            { "id": "s-1", "amount": "2", "unit": "cups", "item": "flour", "checked": false, "sources": ["Bread"], "{{Extra}}": "NEWER-ONLY first" },
            { "id": "s-2", "amount": "", "unit": "", "item": "salt", "checked": false, "sources": [], "{{Extra}}": "NEWER-ONLY second" }
          ],
          "{{Extra}}": {{ExtraValue}}
        }
        """);

    public static JsonNode NewerValue() => JsonNode.Parse(ExtraValue)!;

    public static JsonObject Parse(string json) => JsonNode.Parse(json)!.AsObject();

    /// <summary>The values of <see cref="Extra"/> in the rows, by row id; a row without it is left out.</summary>
    public static Dictionary<string, string> ExtraByRow(JsonNode? rows) =>
        rows!.AsArray()
            .Where(row => row![Extra] is not null)
            .ToDictionary(row => row!["id"]!.GetValue<string>(), row => row![Extra]!.GetValue<string>());

    public static bool SameJson(JsonNode? expected, JsonNode? actual) =>
        JsonElement.DeepEquals(JsonSerializer.SerializeToElement(expected), JsonSerializer.SerializeToElement(actual));
}
