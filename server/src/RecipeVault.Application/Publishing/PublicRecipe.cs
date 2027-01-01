using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using RecipeVault.Application.Sharing;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Publishing;

/// <summary>
/// What a public recipe says, as it was when its owner published it. Its own type, filled field by
/// field, so a field added to <see cref="Recipe"/> later is not public until someone adds it here on
/// purpose. Left out: the owner, the stored ids, the rating, the favorite mark, the picture link and the dates.
/// </summary>
/// <param name="Notes">Empty unless the owner chose to publish them.</param>
/// <param name="Photo">Names the public copy of the owner's picture; null unless they chose to publish it.</param>
public sealed record PublicRecipeContent(
    string Title,
    string Description,
    string Category,
    string Difficulty,
    int PrepTime,
    int CookTime,
    int Servings,
    IReadOnlyList<string> Tags,
    IReadOnlyList<SharedIngredient> Ingredients,
    IReadOnlyList<string> Steps,
    string Notes,
    string? SourceUrl,
    string? Photo)
{
    public static PublicRecipeContent From(Recipe recipe, bool includeNotes, bool includePhoto) => new(
        recipe.Title,
        recipe.Description,
        recipe.Category,
        recipe.Difficulty,
        recipe.PrepTime,
        recipe.CookTime,
        recipe.Servings,
        recipe.Tags,
        recipe.Ingredients
            .Select((ingredient, index) => new SharedIngredient(
                (index + 1).ToString(CultureInfo.InvariantCulture), ingredient.Amount, ingredient.Unit, ingredient.Item))
            .ToList(),
        recipe.Steps,
        includeNotes ? recipe.Notes : string.Empty,
        SharedRecipe.WebLink(recipe.SourceUrl),
        includePhoto ? recipe.Photo : null);

    /// <summary>In bytes, as the JSON sent to the store. Not a property, which would be stored too.</summary>
    public int SizeInBytes() => PublicRecipeJson.Serialize(this).Length;

    /// <summary>Whether both say the same. A record compares its lists by reference, so it cannot tell.</summary>
    public bool Says(PublicRecipeContent other) =>
        PublicRecipeJson.Serialize(this).AsSpan().SequenceEqual(PublicRecipeJson.Serialize(other));
}

/// <summary>A public recipe as anyone can read it.</summary>
public sealed record PublicRecipe(
    string Id,
    bool InDemo,
    string Title,
    string Description,
    string Category,
    string Difficulty,
    int PrepTime,
    int CookTime,
    int Servings,
    IReadOnlyList<string> Tags,
    IReadOnlyList<SharedIngredient> Ingredients,
    IReadOnlyList<string> Steps,
    string Notes,
    string? SourceUrl,
    string? Photo)
{
    /// <summary>Start of the id of every public recipe. No built-in sample's id has this form.</summary>
    public const string IdPrefix = "seed-pub-";

    /// <summary>Random, so it says nothing about the owner's recipe.</summary>
    public static string NewId() => IdPrefix + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(8));

    public static PublicRecipe From(Publication publication)
    {
        var content = publication.Content;
        return new PublicRecipe(
            publication.PublicId,
            publication.InDemo,
            content.Title,
            content.Description,
            content.Category,
            content.Difficulty,
            content.PrepTime,
            content.CookTime,
            content.Servings,
            content.Tags,
            content.Ingredients,
            content.Steps,
            content.Notes,
            content.SourceUrl,
            content.Photo);
    }
}

/// <summary>Public recipes as JSON: the form the stores write (Infrastructure's RecipeJson) and the one the API answers with.</summary>
internal static class PublicRecipeJson
{
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static byte[] Serialize<T>(T value) => JsonSerializer.SerializeToUtf8Bytes(value, Options);
}
