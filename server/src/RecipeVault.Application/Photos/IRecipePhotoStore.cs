using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Photos;

/// <summary>A stored picture. <see cref="Version"/> is the store's version of it, for a conditional delete.</summary>
public sealed record StoredRecipePhoto(string Hash, ReadOnlyMemory<byte> Jpeg, string Version);

/// <summary>A stored picture without its bytes.</summary>
public sealed record RecipePhotoEntry(string RecipeId, string Hash, string Version);

/// <summary>
/// Where the users' own pictures are kept, at most one for a recipe, beside the recipes but never in
/// them, so that no list carries one. <see cref="Recipe.Photo"/> says which picture a recipe has; the
/// two are changed together.
/// </summary>
public interface IRecipePhotoStore
{
    Task<StoredRecipePhoto?> GetAsync(string userId, string recipeId, CancellationToken cancellationToken);

    /// <summary>All pictures of the user, without their bytes.</summary>
    Task<IReadOnlyList<RecipePhotoEntry>> ListAsync(string userId, CancellationToken cancellationToken);

    Task<int> CountAsync(string userId, CancellationToken cancellationToken);

    /// <summary>
    /// Replaces the recipe stored at <paramref name="version"/>, as <see cref="IRecipeRepository.ReplaceAsync"/>
    /// does, and saves the picture with it, in the place of one it had. Both or neither.
    /// </summary>
    Task<ReplaceOutcome> TrySaveAsync(Recipe recipe, string version, JpegPhoto photo, CancellationToken cancellationToken);

    /// <summary>
    /// Replaces the recipe stored at <paramref name="version"/> and deletes its picture with it. Both or
    /// neither; a picture that is already gone is not an error.
    /// </summary>
    Task<ReplaceOutcome> TryRemoveAsync(Recipe recipe, string version, CancellationToken cancellationToken);

    /// <summary>
    /// Deletes a picture alone, for one whose recipe is gone. Does nothing when it is no longer at
    /// <paramref name="version"/>: then it was saved again meanwhile, with a recipe that exists.
    /// </summary>
    Task DeleteAsync(string userId, string recipeId, string version, CancellationToken cancellationToken);
}
