using System.Globalization;
using RecipeVault.Application.Account;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.DeletedRecipes;

/// <summary>
/// Deletes a recipe so that it can be put back for <see cref="KeptDays"/> days, and everything a user can do
/// with the recipes that are kept. The outermost service: the endpoints call this for a delete and for "my
/// data", and none of the services below it.
/// <para>
/// With the switch off (<paramref name="isOn"/>) a delete is for good, as it was before this existed. What is
/// kept already can still be restored and erased then.
/// </para>
/// </summary>
public sealed class DeletedRecipeService(
    IDeletedRecipeStore deletedRecipes,
    IRecipeRepository recipes,
    RecipeSharingService sharing,
    RecipePhotoService photos,
    IRecipePhotoStore photoStore,
    PublicationRemovalService publications,
    PublishedRecipeRemovalService removal,
    TimeProvider clock,
    Func<bool> isOn)
{
    /// <summary>How long a deleted recipe is kept. Checked here by the app's own clock, whatever the store still has.</summary>
    public const int KeptDays = 30;

    /// <summary>Most deleted recipes kept for one user; the oldest make room.</summary>
    public const int MaxKept = 100;

    /// <summary>Most bytes of deleted recipes and their pictures kept for one user; the oldest make room.</summary>
    public const long MaxKeptBytes = 20_000_000;

    /// <summary>From here the list is called full: one more recipe of a usual size may push out the oldest.</summary>
    public const long FullBytes = 19_000_000;

    public const string SwitchedOffMessage =
        "Recipes cannot be deleted for a few minutes while the app is updated. Nothing was deleted.";

    public const string TooLargeMessage =
        "This recipe is too large to keep for 30 days. Shorten it first, or use Delete My Data.";

    private readonly DeletedRecipeRestoreService _restoring =
        new(deletedRecipes, recipes, sharing, photos, photoStore, publications, clock);

    /// <summary>
    /// Deletes the recipe and keeps it. With <paramref name="expectedVersion"/> (an HTTP <c>If-Match</c>,
    /// compared strongly) only at that version: otherwise <see cref="RecipeResultStatus.PreconditionFailed"/>
    /// with the current one. With <paramref name="mustBeKept"/> the delete is refused while the switch is
    /// off (<see cref="RecipeResultStatus.Conflict"/>) and for a recipe too large to keep
    /// (<see cref="RecipeResultStatus.LimitReached"/>); without it, the delete is for good in both cases.
    /// </summary>
    public async Task<RecipeResult<RecipeDeleted>> DeleteAsync(
        string userId, string id, string? expectedVersion, bool mustBeKept, CancellationToken cancellationToken)
    {
        if (!isOn())
        {
            return mustBeKept
                ? RecipeResult<RecipeDeleted>.Conflict(SwitchedOffMessage)
                : await DeleteForGoodAsync(userId, id, expectedVersion, cancellationToken);
        }

        RecipeResult<RecipeDeleted> result;
        try
        {
            result = await MoveAsync(userId, id, expectedVersion, cancellationToken);
        }
        catch (DeletedRecipeTooLargeException)
        {
            // An answer and not a failure: nothing was deleted, because the recipe cannot be kept whole. Who
            // was promised that the delete can be undone is told so. Who was not gets the delete there was
            // before recipes were kept, or a recipe this large could never be deleted to make room. Only this
            // exception leads there: after any other failure the recipe may be kept, or be there still.
            return mustBeKept
                ? RecipeResult<RecipeDeleted>.LimitReached(TooLargeMessage)
                : await DeleteForGoodAsync(userId, id, expectedVersion, cancellationToken);
        }

        if (result.Status is RecipeResultStatus.Ok or RecipeResultStatus.NotFound)
        {
            // Also when it was already gone: that is how the same request again finishes what a failure left.
            await CleanUpAsync(userId, id, result.Status == RecipeResultStatus.Ok);
        }

        if (result.Status == RecipeResultStatus.Ok)
        {
            await MakeRoomAsync(userId);
        }

        return result;
    }

    /// <summary>What the user can still restore, newest first.</summary>
    public async Task<KeptRecipes> ListAsync(string userId, CancellationToken cancellationToken)
    {
        var now = clock.GetUtcNow();
        var kept = (await deletedRecipes.ListAsync(userId, cancellationToken))
            .Select(recipe => new KeptRecipe(recipe, DaysLeft(recipe, now)))
            .Where(recipe => recipe.DaysLeft > 0)
            .ToList();
        return new KeptRecipes(kept, kept.Count >= MaxKept || kept.Sum(recipe => recipe.Recipe.Bytes) >= FullBytes);
    }

    /// <inheritdoc cref="DeletedRecipeRestoreService.RestoreAsync"/>
    public Task<RestoreResult> RestoreAsync(string userId, string deletedId, CancellationToken cancellationToken) =>
        _restoring.RestoreAsync(userId, deletedId, cancellationToken);

    /// <summary>Deletes one kept recipe for good. Fine when it is gone, or when the id is none.</summary>
    public Task DeleteForeverAsync(string userId, string deletedId, CancellationToken cancellationToken) =>
        DeletedRecipeId.IsValid(deletedId)
            ? deletedRecipes.RemoveAsync(userId, deletedId, cancellationToken)
            : Task.CompletedTask;

    /// <summary>Deletes all kept recipes for good. A failure part-way leaves the rest, and the same call again finishes.</summary>
    public Task EmptyAsync(string userId, CancellationToken cancellationToken) =>
        deletedRecipes.RemoveAllAsync(userId, cancellationToken);

    /// <summary>
    /// As <see cref="PublishedRecipeRemovalService.DeleteUserDataAsync"/>; the kept recipes are part of the
    /// recipes. Also with the switch off. The public copies and the links go first, because erasing what is
    /// kept can take a minute or stop part-way, and nothing may stay public or shared meanwhile. The kept
    /// recipes go next, and once more afterwards, for a delete that ran meanwhile.
    /// </summary>
    public async Task<DeletedUserData> DeleteUserDataAsync(string userId, UserDataParts parts, CancellationToken cancellationToken)
    {
        if (!parts.HasFlag(UserDataParts.Recipes))
        {
            return await removal.DeleteUserDataAsync(userId, parts, cancellationToken);
        }

        await publications.RemoveAllAsync(userId, cancellationToken);
        await sharing.TurnOffAllAsync(userId, cancellationToken);
        await deletedRecipes.RemoveAllAsync(userId, cancellationToken);
        var deleted = await removal.DeleteUserDataAsync(userId, parts, cancellationToken);
        await deletedRecipes.RemoveAllAsync(userId, cancellationToken);
        return deleted;
    }

    /// <summary>
    /// The days until a kept recipe expires, rounded up; 0 when it has. Never more than
    /// <see cref="KeptDays"/>, also when another server's clock was a little ahead of this one.
    /// </summary>
    internal static int DaysLeft(DeletedRecipe recipe, DateTimeOffset now)
    {
        var deletedAt = DateTimeOffset.Parse(recipe.DeletedAt, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal);
        return (int)Math.Clamp(Math.Ceiling((deletedAt.AddDays(KeptDays) - now).TotalDays), 0, KeptDays);
    }

    private async Task<RecipeResult<RecipeDeleted>> DeleteForGoodAsync(
        string userId, string id, string? expectedVersion, CancellationToken cancellationToken)
    {
        if (expectedVersion is null)
        {
            return await removal.DeleteAsync(userId, id, cancellationToken)
                ? RecipeResult<RecipeDeleted>.Ok(new RecipeDeleted(DeletedId: null))
                : RecipeResult<RecipeDeleted>.NotFound();
        }

        var result = await removal.DeleteIfMatchAsync(userId, id, expectedVersion, cancellationToken);
        return result.Status switch
        {
            RecipeResultStatus.Ok => RecipeResult<RecipeDeleted>.Ok(new RecipeDeleted(DeletedId: null)),
            RecipeResultStatus.NotFound => RecipeResult<RecipeDeleted>.NotFound(),
            RecipeResultStatus.PreconditionFailed => RecipeResult<RecipeDeleted>.PreconditionFailed(result.Version!, result.Error!),
            _ => throw new InvalidOperationException($"A conditional delete gave the unexpected status {result.Status}."),
        };
    }

    private async Task<RecipeResult<RecipeDeleted>> MoveAsync(
        string userId, string id, string? expectedVersion, CancellationToken cancellationToken)
    {
        // Read first, as RecipeService.DeleteIfMatchAsync does: a version the store could never hold (a
        // weak tag) is refused here and never sent to the store.
        if (expectedVersion is not null
            && await RefusalAsync(userId, id, expectedVersion, cancellationToken) is { } refusal)
        {
            return refusal;
        }

        var outcome = await deletedRecipes.MoveAsync(userId, id, expectedVersion, clock.GetUtcNow(), cancellationToken);
        return outcome.Status switch
        {
            MoveStatus.Moved => RecipeResult<RecipeDeleted>.Ok(new RecipeDeleted(outcome.DeletedId!)),
            MoveStatus.NotFound => RecipeResult<RecipeDeleted>.NotFound(),
            MoveStatus.Conflict when expectedVersion is not null => await ChangedAsync(userId, id, cancellationToken),
            _ => throw new InvalidOperationException($"An unconditional move gave the unexpected status {outcome.Status}."),
        };
    }

    /// <summary>Why a conditional delete is refused, from what is stored now; null when it is not.</summary>
    private async Task<RecipeResult<RecipeDeleted>?> RefusalAsync(
        string userId, string id, string expectedVersion, CancellationToken cancellationToken)
    {
        var current = await recipes.GetForUpdateAsync(userId, id, cancellationToken);
        if (current is null)
        {
            return RecipeResult<RecipeDeleted>.NotFound();
        }

        return string.Equals(current.Version, expectedVersion, StringComparison.Ordinal) ? null : PreconditionFailed(current);
    }

    /// <summary>The store refused the version: read once more for the one to report. Gone meanwhile is "not found".</summary>
    private async Task<RecipeResult<RecipeDeleted>> ChangedAsync(string userId, string id, CancellationToken cancellationToken) =>
        await recipes.GetForUpdateAsync(userId, id, cancellationToken) is { } latest
            ? PreconditionFailed(latest)
            : RecipeResult<RecipeDeleted>.NotFound();

    private static RecipeResult<RecipeDeleted> PreconditionFailed(VersionedRecipe current) =>
        RecipeResult<RecipeDeleted>.PreconditionFailed(current.Version, RecipeService.PreconditionFailedMessage);

    /// <summary>
    /// Ends what belonged to the recipe: its links, a picture left behind, its public copy. Each looks at
    /// what is there now and never deletes a recipe, because the user may have put this one back already.
    /// </summary>
    private async Task CleanUpAsync(string userId, string id, bool deleted)
    {
        await CleanUpAfterDelete.RunAsync(deleted, () => sharing.TurnOffAsync(userId, id, CancellationToken.None));
        await CleanUpAfterDelete.RunAsync(deleted, () => photos.RemoveStaleAsync(userId, id, CancellationToken.None));
        await CleanUpAfterDelete.RunAsync(deleted, () => publications.RemoveAsync(userId, id, CancellationToken.None));
    }

    /// <summary>Removes the oldest until what is kept is within both limits. Not cancelled with the request: the recipe is deleted.</summary>
    private async Task MakeRoomAsync(string userId)
    {
        try
        {
            var kept = await deletedRecipes.ListAsync(userId, CancellationToken.None);
            var (count, bytes) = (kept.Count, kept.Sum(recipe => recipe.Bytes));
            foreach (var oldest in kept.Reverse())
            {
                if (count <= MaxKept && bytes <= MaxKeptBytes)
                {
                    break;
                }

                await deletedRecipes.RemoveAsync(userId, oldest.Id, CancellationToken.None);
                count--;
                bytes -= oldest.Bytes;
            }
        }
        catch (RecipeStoreException)
        {
            // The store is busy or unavailable. The recipe is deleted and kept, which is what was asked for,
            // so a failure now would only tell the user something untrue. A few recipes too many stay until
            // the next delete, which makes room again, or until they expire.
        }
    }
}
