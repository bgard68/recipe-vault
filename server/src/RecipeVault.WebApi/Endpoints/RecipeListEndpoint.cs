using RecipeVault.Application.Recipes;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// <c>GET /api/recipes</c>: the signed-in user's recipes, filtered, whole or a page at a time.
/// Its own file because it has two modes and its own query checks; the other recipe routes are
/// in <see cref="RecipeEndpoints"/>.
/// </summary>
internal static class RecipeListEndpoint
{
    /// <summary>
    /// Longest <c>q</c> accepted. A search is a few words; the cap keeps an untrusted value bounded
    /// before it is parsed (<see cref="RecipeSearch"/>) and hashed into page tokens.
    /// </summary>
    public const int MaxSearchLength = 200;

    /// <summary>Longest <c>category</c> accepted; categories are single words.</summary>
    public const int MaxCategoryLength = 100;

    public static readonly string SearchTooLongMessage = $"q must be at most {MaxSearchLength} characters.";
    public static readonly string CategoryTooLongMessage = $"category must be at most {MaxCategoryLength} characters.";

    /// <summary>
    /// Without <c>limit</c>, every matching recipe as before (<c>continuationToken</c> null). With
    /// <c>limit</c>, one page and the token for the next (<see cref="ListPaging"/>).
    /// </summary>
    public static async Task<IResult> ListAsync(
        HttpContext context,
        RecipeService recipes,
        RecipePageService pages,
        CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var query = context.Request.Query;
        var (paging, pagingError) = ListPaging.Parse(query);
        if (pagingError is not null)
        {
            return pagingError;
        }

        var search = query["q"].FirstOrDefault();
        if (search is { Length: > MaxSearchLength })
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, SearchTooLongMessage);
        }

        var category = query["category"].FirstOrDefault();
        if (category is { Length: > MaxCategoryLength })
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, CategoryTooLongMessage);
        }

        var filter = new RecipeQuery(
            Search: search,
            Category: category,
            FavoritesOnly: query["favorite"].FirstOrDefault() == "true");
        if (paging is null)
        {
            var list = await recipes.ListAsync(user.UserId, filter, cancellationToken);
            return Results.Json(new RecipeListResponse(
                recipes.StorageBackend, user, list.Recipes(), RecipeEndpoints.ETags(list.VersionsById()), null));
        }

        var page = await pages.ListPageAsync(user.UserId, filter, paging.Limit, paging.Continuation, cancellationToken);
        if (page.Status != RecipeResultStatus.Ok)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, page.Error!);
        }

        var found = page.Value!;
        return Results.Json(new RecipeListResponse(
            recipes.StorageBackend,
            user,
            found.Recipes.Recipes(),
            RecipeEndpoints.ETags(found.Recipes.VersionsById()),
            found.ContinuationToken));
    }
}
