using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;

namespace RecipeVault.Application.Account;

/// <summary>What one "delete my data" call deleted: recipes, and Idempotency-Key records.</summary>
public sealed record DeletedUserData(int Recipes, int KeyRecords);

/// <summary>
/// "Delete my data": the parts the signed-in user chose, and nothing else. Recipes take their
/// Idempotency-Key records with them; the "samples added" marker stays, so the samples do not come
/// back on the next list (restoring them is an explicit request, as after deleting them one by
/// one). Deleting the recipes leaves the meal plan, whose entries hold their own titles, and the
/// shopping list.
/// <para>
/// Not atomic: each record is deleted on its own, so a failure part-way (a throttled store, the
/// client hanging up) leaves the rest, and the same request again finishes the job; once nothing
/// is left it deletes nothing and reports 0. Recipes go first, then the key records: a key record
/// left behind by a failure only makes a repeat of that keyed request replay (its recipes are
/// gone), never recreate them, until the retry removes it. A write the user makes while this runs
/// may survive it.
/// </para>
/// <para>
/// Sharing ends before anything else, so no link outlives the request that deletes the
/// recipes. It is ended once more after the recipes: a link made while this ran is found then, and
/// one made later finds its recipe gone and removes itself (<see cref="RecipeSharingService"/>).
/// </para>
/// </summary>
public sealed class UserDataService(
    IRecipeEraser recipes, IIdempotencyEraser keys, IUserDocumentStore documents, RecipeSharingService sharing)
{
    public async Task<DeletedUserData> DeleteAsync(string userId, UserDataParts parts, CancellationToken cancellationToken)
    {
        var deleted = new DeletedUserData(0, 0);
        if (parts.HasFlag(UserDataParts.Recipes))
        {
            deleted = await DeleteRecipesAsync(userId, cancellationToken);
        }

        if (parts.HasFlag(UserDataParts.MealPlan))
        {
            await documents.DeleteAsync(userId, UserDocumentKinds.MealPlan.Name, cancellationToken);
        }

        if (parts.HasFlag(UserDataParts.ShoppingList))
        {
            await documents.DeleteAsync(userId, UserDocumentKinds.ShoppingList.Name, cancellationToken);
        }

        return deleted;
    }

    /// <summary>The recipes and everything that exists only because of them.</summary>
    private async Task<DeletedUserData> DeleteRecipesAsync(string userId, CancellationToken cancellationToken)
    {
        await sharing.TurnOffAllAsync(userId, cancellationToken);
        var deletedRecipes = await recipes.DeleteAllRecipesAsync(userId, cancellationToken);
        await sharing.TurnOffAllAsync(userId, cancellationToken);
        var deletedKeys = await keys.DeleteAllRecordsAsync(userId, cancellationToken);
        return new DeletedUserData(deletedRecipes, deletedKeys);
    }
}
