using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Publishing;

/// <summary>
/// The public recipes that accounts are given beside the built-in samples. The owner is given none:
/// they have the recipes these were made from.
/// </summary>
public sealed class PublicSamples(PublicRecipeCache cache, PublishingOwner owner)
{
    /// <summary>
    /// Copies owned by <paramref name="userId"/>, not yet dated. Without the picture: a copy shows the
    /// public one by its id. A store that cannot be read is the caller's to report; giving out the
    /// samples without these would leave them out for good.
    /// </summary>
    public async Task<IReadOnlyList<Recipe>> ForUserAsync(string userId, CancellationToken cancellationToken)
    {
        if (owner.IsOwner(userId))
        {
            return [];
        }

        var snapshot = await cache.GetAsync(cancellationToken);
        return snapshot.Publications.Where(p => p.ForNewAccounts).Select(p => CopyFor(userId, p)).ToList();
    }

    private static Recipe CopyFor(string userId, Publication publication)
    {
        var content = publication.Content;
        return new Recipe(
            publication.PublicId,
            userId,
            content.Title,
            content.Description,
            content.Category,
            content.Difficulty,
            content.PrepTime,
            content.CookTime,
            content.Servings,
            Rating: 0,
            Favorite: false,
            content.Tags,
            content.Ingredients.Select(i => new Ingredient(i.Id, i.Amount, i.Unit, i.Item)).ToList(),
            content.Steps,
            content.Notes,
            ImageUrl: null,
            content.SourceUrl,
            CreatedAt: publication.PublishedAt,
            UpdatedAt: publication.PublishedAt);
    }
}
