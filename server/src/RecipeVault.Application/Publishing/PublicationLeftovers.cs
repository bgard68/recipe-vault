using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Publishing;

/// <summary>
/// Takes back what is public of a recipe that does not exist any more, or the public picture of one that
/// has none: a publish that was given up can land after either was removed, when nobody looks again. A
/// recipe that has another picture is left alone, because that is an ordinary change since.
/// </summary>
public sealed class PublicationLeftovers(IRecipeRepository recipes, PublicationRemovalService removal)
{
    /// <summary>
    /// The user's publications that are left, in the same order, each with its recipe: null when that is
    /// gone or was not found, and the publication could not be taken back.
    /// </summary>
    /// <exception cref="RecipeStoreException">The recipes could not be read; nothing was taken back.</exception>
    public async Task<IReadOnlyList<(Publication Publication, Recipe? Recipe)>> TakeBackAsync(
        string userId, IReadOnlyList<Publication> published, CancellationToken cancellationToken)
    {
        if (published.Count == 0)
        {
            return [];
        }

        var current = (await recipes.GetManyAsync(userId, published.Select(p => p.RecipeId).ToList(), cancellationToken))
            .ToDictionary(r => r.Recipe.Id, r => r.Recipe, StringComparer.Ordinal);
        var left = new List<(Publication, Recipe?)>();
        var storeFailed = false;
        foreach (var listed in published)
        {
            var (publication, recipe) = (listed, current.GetValueOrDefault(listed.RecipeId));
            if (!storeFailed && IsLeftover(publication, recipe))
            {
                try
                {
                    // Looked for once more by itself: an incomplete or old answer is no proof.
                    recipe = (await recipes.GetForUpdateAsync(userId, publication.RecipeId, cancellationToken))?.Recipe;
                    if (recipe is null)
                    {
                        await removal.RemoveAsync(userId, publication.RecipeId, cancellationToken);
                        continue;
                    }

                    if (IsLeftover(publication, recipe))
                    {
                        await removal.RemovePhotoAsync(userId, publication.RecipeId, publication.Content.Photo, cancellationToken);
                        publication = publication with { Content = publication.Content with { Photo = null } };
                    }
                }
                catch (RecipeStoreException)
                {
                    // The store is busy, unavailable or timed out, so the rest is not tried either. The
                    // owner still gets the list, in which what is left is shown as changed and can be
                    // removed by hand; opening it again also tries again.
                    storeFailed = true;
                }
            }

            left.Add((publication, recipe));
        }

        return left;
    }

    private static bool IsLeftover(Publication publication, Recipe? recipe) =>
        recipe is null || (publication.Content.Photo is not null && recipe.Photo is null);
}
