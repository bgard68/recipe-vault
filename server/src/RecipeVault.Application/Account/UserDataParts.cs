namespace RecipeVault.Application.Account;

/// <summary>What a user can choose to delete, alone or together.</summary>
[Flags]
public enum UserDataParts
{
    None = 0,

    /// <summary>Every recipe, with what belongs to the recipes: their share links and the Idempotency-Key records.</summary>
    Recipes = 1,

    MealPlan = 2,

    ShoppingList = 4,
}
