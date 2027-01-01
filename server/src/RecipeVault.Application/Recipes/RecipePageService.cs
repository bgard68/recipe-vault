using RecipeVault.Application.Publishing;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// The paged recipe list (<c>GET /api/recipes?limit=</c>). The unpaged list stays
/// <see cref="RecipeService.ListAsync"/>; this is its own class so the paging seam
/// (<see cref="IRecipePageReader"/>) does not widen <see cref="RecipeService"/>.
/// </summary>
public sealed class RecipePageService(
    IRecipeRepository repository,
    IRecipePageReader pages,
    ISampleRecipeSource samples,
    TimeProvider clock,
    PublicSamples? publicSamples = null)
{
    /// <summary>Most recipes one page may ask for.</summary>
    public const int MaxLimit = 200;

    public const string InvalidContinuationMessage =
        "The continuation token is not valid for this list. Load the list again from the start.";

    /// <summary>
    /// One page of the user's recipes that match <paramref name="query"/>, newest first, with the
    /// opaque token for the next page (null at the end). <paramref name="continuation"/> is a
    /// token from an earlier page of the same user and query, or null for the first page; any
    /// other is <see cref="RecipeResultStatus.Invalid"/>.
    /// </summary>
    public async Task<RecipeResult<PagedRecipes>> ListPageAsync(
        string userId,
        RecipeQuery query,
        int limit,
        string? continuation,
        CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, MaxLimit);

        string? storeToken = null;
        if (continuation is not null)
        {
            storeToken = RecipePageToken.Unwrap(continuation, userId, query);
            if (storeToken is null)
            {
                return RecipeResult<PagedRecipes>.Invalid(InvalidContinuationMessage);
            }
        }
        else
        {
            // As the unpaged list: the first page is the first thing a new account's client asks
            // for, so the samples are added here (once per account, by the store's marker). Later
            // pages follow a first page, so they skip it.
            await repository.SeedSamplesOnceAsync(
                userId, ct => samples.StampedWithPublicAsync(publicSamples, userId, clock, ct), cancellationToken);
        }

        var page = await pages.ReadPageAsync(userId, query, limit, storeToken, cancellationToken);
        if (page is null)
        {
            return RecipeResult<PagedRecipes>.Invalid(InvalidContinuationMessage);
        }

        string? next = null;
        if (page.NextToken is not null)
        {
            // A store token too long to hand out cannot be cut short or dropped without losing the
            // rest of the list, and there is no shorter way to say where the next page starts, so
            // the page is refused as the store being unavailable (503) rather than answered with
            // an unexpected 500 or a list that silently ends early. Not expected: the longest
            // token measured is about an eighth of the cap (RecipePageToken.MaxLength). The inner
            // exception carries the sizes only, which the web layer logs; never the token.
            next = RecipePageToken.TryWrap(page.NextToken, userId, query)
                ?? throw new RecipeStoreException(
                    RecipeStoreFailureKind.Unavailable,
                    retryAfter: null,
                    activityId: null,
                    new RecipePageTokenTooLongException(page.NextToken.Length, RecipePageToken.MaxLength, limit));
        }

        return RecipeResult<PagedRecipes>.Ok(new PagedRecipes(page.Recipes, next));
    }
}

/// <summary>A page of the list as the API returns it: the recipes, and the client's token for the next page.</summary>
public sealed record PagedRecipes(IReadOnlyList<VersionedRecipe> Recipes, string? ContinuationToken);
