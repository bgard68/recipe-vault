namespace RecipeVault.Application.Recipes;

/// <summary>
/// Reads the user's recipe list one page at a time, newest <c>updatedAt</c> first, filtered by a
/// <see cref="RecipeQuery"/>. Kept apart from <see cref="IRecipeRepository"/> because only the
/// paged list needs it, and each store pages in its own way: Cosmos DB with the SDK's
/// continuation token, the other stores by offset.
/// </summary>
public interface IRecipePageReader
{
    /// <summary>
    /// At most <paramref name="limit"/> of the user's recipes that match <paramref name="query"/>,
    /// starting where <paramref name="storeToken"/> (a <see cref="RecipePage.NextToken"/> this
    /// store gave for the same user and query) left off, or at the start when it is null. Null
    /// when the store cannot use <paramref name="storeToken"/>: it is malformed or not one of its
    /// own. Every read is scoped to <paramref name="userId"/>'s partition, whatever the token holds.
    /// </summary>
    Task<RecipePage?> ReadPageAsync(
        string userId,
        RecipeQuery query,
        int limit,
        string? storeToken,
        CancellationToken cancellationToken);
}

/// <summary>
/// One page of the list: the recipes with their versions, and the store's token for the next
/// page, or null when there is no more. A page may hold fewer than the limit and still have a
/// next page (see each store), and the last page may be empty.
/// </summary>
public sealed record RecipePage(IReadOnlyList<VersionedRecipe> Recipes, string? NextToken);
