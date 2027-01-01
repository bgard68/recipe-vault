using RecipeVault.Application.Publishing;
using RecipeVault.Application.Sharing;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>
/// What a stored document reads as where it lacks a field, because the version that wrote it did not
/// have the field yet: one blank of each stored type. A field added to one of these types does not
/// compile until its default is given here. Null in a blank means the field may be missing.
/// A type that only one store knows has its blank with it (<see cref="IStoredBlank"/>).
/// </summary>
internal static class StoredDefaults
{
    /// <summary>For a recipe without a time: listed last, and the same at every read.</summary>
    private const string UnknownTime = "1970-01-01T00:00:00.000Z";

    private static readonly RecipeShare BlankShare = new(UserId: "", RecipeId: "", TokenHash: "", RecipeCreatedAt: "");

    /// <summary>
    /// The choices and numbers are those of a new recipe. Not a blank title: an update refuses one, so
    /// the recipe could not even be marked a favorite. A share's blanks match no link and no recipe,
    /// so a record without its field opens nothing.
    /// </summary>
    private static readonly Dictionary<Type, object> Blanks = new()
    {
        [typeof(Recipe)] = new Recipe(
            Id: "",
            UserId: "",
            Title: "Untitled recipe",
            Description: "",
            Category: RecipeRules.DefaultCategory,
            Difficulty: RecipeRules.DefaultDifficulty,
            PrepTime: RecipeRules.PrepTime.Default,
            CookTime: RecipeRules.CookTime.Default,
            Servings: RecipeRules.Servings.Default,
            Rating: RecipeRules.Rating.Default,
            Favorite: false,
            Tags: [],
            Ingredients: [],
            Steps: [],
            Notes: "",
            ImageUrl: null,
            SourceUrl: null,
            CreatedAt: UnknownTime,
            UpdatedAt: UnknownTime,
            Photo: null),
        [typeof(Ingredient)] = new Ingredient(Id: "", Amount: "", Unit: "", Item: ""),
        [typeof(MealPlan)] = MealPlan.Empty,
        [typeof(MealPlanEntry)] = new MealPlanEntry(Id: "", Date: "", RecipeId: "", Title: "", RecipeRules.Servings.Default),
        [typeof(ShoppingList)] = ShoppingList.Empty,
        [typeof(ShoppingItem)] = new ShoppingItem(Id: "", Amount: "", Unit: "", Item: "", Checked: false, Sources: []),
        [typeof(RecipeShare)] = BlankShare,
        [typeof(VersionedRecipeShare)] = new VersionedRecipeShare(BlankShare, Version: ""),
        [typeof(PublicRecipeContent)] = new PublicRecipeContent(
            Title: "Untitled recipe",
            Description: "",
            Category: RecipeRules.DefaultCategory,
            Difficulty: RecipeRules.DefaultDifficulty,
            PrepTime: RecipeRules.PrepTime.Default,
            CookTime: RecipeRules.CookTime.Default,
            Servings: RecipeRules.Servings.Default,
            Tags: [],
            Ingredients: [],
            Steps: [],
            Notes: "",
            SourceUrl: null,
            Photo: null),
        [typeof(SharedIngredient)] = new SharedIngredient(Id: "", Amount: "", Unit: "", Item: ""),
    };

    /// <summary>The blank of this type, or null for one that has no defaults.</summary>
    public static object? Of(Type type) => type.IsAssignableTo(typeof(IStoredBlank))
        ? type.GetProperty(nameof(IStoredBlank.Blank))!.GetValue(null)
        : Blanks.GetValueOrDefault(type);
}
