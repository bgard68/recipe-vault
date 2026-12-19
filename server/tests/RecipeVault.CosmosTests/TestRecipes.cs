using RecipeVault.Domain.Recipes;

namespace RecipeVault.CosmosTests;

internal static class TestRecipes
{
    /// <summary>The id of the per-user "samples added" marker document (SamplesMarker.MarkerId, internal to Infrastructure).</summary>
    public const string MarkerId = "samples-marker";

    /// <summary>A fresh user id, so no test sees another test's documents.</summary>
    public static string NewUserId(string label) => $"{label}-{Guid.NewGuid():N}";

    public static Recipe Make(string userId, string id, string title = "Toast", string updatedAt = "2025-01-01T00:00:00.000Z") =>
        new(
            Id: id,
            UserId: userId,
            Title: title,
            Description: "Bread, heated.",
            Category: "Breakfast",
            Difficulty: "Easy",
            PrepTime: 1,
            CookTime: 3,
            Servings: 1,
            Rating: 4,
            Favorite: false,
            Tags: ["quick"],
            Ingredients: [new Ingredient("i-1", "2", "slices", "bread")],
            Steps: ["Toast it."],
            Notes: string.Empty,
            ImageUrl: null,
            SourceUrl: null,
            CreatedAt: "2025-01-01T00:00:00.000Z",
            UpdatedAt: updatedAt);
}
