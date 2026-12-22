using RecipeVault.Domain.Kitchen;

namespace RecipeVault.Application.UserDocuments;

/// <summary>
/// One kind of document a user has at most one of: the name it is stored under, what a user who
/// has none sees, and the Domain rules that turn input into a valid one.
/// </summary>
public sealed record UserDocumentKind<TInput, TDocument>(
    string Name,
    TDocument Empty,
    Func<TInput, KitchenBuildResult<TDocument>> Build)
    where TDocument : class;

/// <summary>The kinds the app has.</summary>
public static class UserDocumentKinds
{
    public static UserDocumentKind<IReadOnlyList<MealPlanEntryInput>, MealPlan> MealPlan { get; } =
        new("meal-plan", Domain.Kitchen.MealPlan.Empty, MealPlanBuilder.Build);

    public static UserDocumentKind<IReadOnlyList<ShoppingItemInput>, ShoppingList> ShoppingList { get; } =
        new("shopping-list", Domain.Kitchen.ShoppingList.Empty, ShoppingListBuilder.Build);
}
