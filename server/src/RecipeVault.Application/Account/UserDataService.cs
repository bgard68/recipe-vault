using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Application.Account;

/// <summary>What "delete all my data" deleted: recipes, and Idempotency-Key records.</summary>
public sealed record DeletedUserData(int Recipes, int KeyRecords);

/// <summary>
/// "Delete all my data": every recipe and every Idempotency-Key record of the signed-in user, and
/// nothing else -- the "samples added" marker stays, so the samples do not come back on the next
/// list (restoring them is an explicit request, as after deleting them one by one).
/// <para>
/// Not atomic: each record is deleted on its own, so a failure part-way (a throttled store, the
/// client hanging up) leaves the rest, and the same request again finishes the job; once nothing
/// is left it deletes nothing and reports 0. Recipes go first, then the key records: a key record
/// left behind by a failure only makes a repeat of that keyed request replay (its recipes are
/// gone), never recreate them, until the retry removes it. A write the user makes while this runs
/// may survive it.
/// </para>
/// </summary>
public sealed class UserDataService(IRecipeEraser recipes, IIdempotencyEraser keys)
{
    public async Task<DeletedUserData> DeleteAllAsync(string userId, CancellationToken cancellationToken)
    {
        var deletedRecipes = await recipes.DeleteAllRecipesAsync(userId, cancellationToken);
        var deletedKeys = await keys.DeleteAllRecordsAsync(userId, cancellationToken);
        return new DeletedUserData(deletedRecipes, deletedKeys);
    }
}
