using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.DeletedRecipes;

/// <summary>
/// A deleted recipe that is still kept, without its content. <paramref name="DeletedAt"/> has the form of
/// the recipe's own dates (<see cref="IsoTimestamp"/>), and <paramref name="Bytes"/> is the recipe and its
/// picture together.
/// </summary>
public sealed record DeletedRecipe(string Id, string RecipeId, string Title, string DeletedAt, long Bytes)
{
    /// <summary>Start of every id of this feature; no recipe id can start with it.</summary>
    public const string IdPrefix = "deleted-";
}

/// <summary>
/// Found for a restore. <paramref name="RestoredAs"/> is set when it was restored already; then
/// <paramref name="Content"/> is null.
/// </summary>
public sealed record DeletedRecipeFound(DeletedRecipe? Entry, DeletedRecipeContent? Content, RestoredRecipe? RestoredAs, string Version);

/// <summary>What a restore brings back. <paramref name="HasPhoto"/>: a copy of its picture is kept too.</summary>
public sealed record DeletedRecipeContent(Recipe Recipe, bool HasPhoto);

/// <summary>The id a restored recipe has now, and whether that is another one than it had.</summary>
public sealed record RestoredRecipe(string RecipeId, bool NewId);

public enum MoveStatus
{
    Moved,

    /// <summary>The stored recipe is not at the expected version; nothing was changed.</summary>
    Conflict,

    /// <summary>The user has no recipe with that id.</summary>
    NotFound,
}

/// <summary><paramref name="DeletedId"/> is set when <paramref name="Status"/> is <see cref="MoveStatus.Moved"/>.</summary>
public sealed record MoveOutcome(MoveStatus Status, string? DeletedId = null);

public enum RestoreStatus
{
    Restored,

    /// <summary>The user has a recipe with that id; nothing was changed.</summary>
    IdTaken,

    /// <summary>The deleted recipe is gone, or restored already, or no longer as it was found; nothing was changed.</summary>
    Changed,
}

/// <summary><paramref name="Recipe"/> is set when <paramref name="Status"/> is <see cref="RestoreStatus.Restored"/>.</summary>
public sealed record RestoreOutcome(RestoreStatus Status, VersionedRecipe? Recipe = null);

/// <summary>
/// Where deleted recipes are kept until they expire: for each one a small header, its content, and its
/// picture. A restore leaves a marker in the header's place, so that the same restore again gets the same
/// answer. Every call is scoped to one user. A failure that is the store's state is a
/// <see cref="RecipeStoreException"/>, as everywhere.
/// </summary>
public interface IDeletedRecipeStore
{
    /// <summary>
    /// Deletes the recipe and keeps it, with its picture, all or nothing. With <paramref name="version"/>
    /// null, whatever is stored now; <see cref="MoveStatus.Conflict"/> is then no answer: a recipe that
    /// keeps changing is a <see cref="RecipeStoreException"/>. A store that cannot change recipe and
    /// picture in one step may leave the picture to the caller's clean-up, as
    /// <see cref="IRecipeRepository.DeleteAsync"/> does.
    /// </summary>
    /// <exception cref="DeletedRecipeTooLargeException">It cannot be kept whole; nothing was changed.</exception>
    Task<MoveOutcome> MoveAsync(string userId, string recipeId, string? version, DateTimeOffset now, CancellationToken cancellationToken);

    /// <summary>Headers only, newest first, expired ones too (the service leaves them out). No markers.</summary>
    Task<IReadOnlyList<DeletedRecipe>> ListAsync(string userId, CancellationToken cancellationToken);

    /// <summary>The deleted recipe or its marker, expired or not; null when there is neither.</summary>
    Task<DeletedRecipeFound?> FindAsync(string userId, string deletedId, CancellationToken cancellationToken);

    /// <summary>
    /// Puts it back as the recipe <paramref name="asId"/>, which is its old id or the derived one, with its
    /// picture, and leaves the marker. All or nothing. Never overwrites a recipe.
    /// </summary>
    Task<RestoreOutcome> TryRestoreAsync(string userId, string deletedId, DeletedRecipeFound found, string asId, CancellationToken cancellationToken);

    /// <summary>Deletes it for good. Fine when it is gone already. A marker stays.</summary>
    Task RemoveAsync(string userId, string deletedId, CancellationToken cancellationToken);

    /// <summary>Deletes everything of this feature that the user has, markers too.</summary>
    Task RemoveAllAsync(string userId, CancellationToken cancellationToken);
}

/// <summary>
/// The recipe is larger than a store can keep in one step (<see cref="IDeletedRecipeStore.MoveAsync"/>).
/// Nothing was changed. The message holds no recipe content.
/// </summary>
public sealed class DeletedRecipeTooLargeException : Exception
{
    private const string Text = "The recipe is too large to be kept after a delete; nothing was deleted.";

    public DeletedRecipeTooLargeException()
        : base(Text)
    {
    }

    public DeletedRecipeTooLargeException(Exception innerException)
        : base(Text, innerException)
    {
    }
}
