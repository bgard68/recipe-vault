using System.Globalization;
using RecipeVault.Application.Recipes;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// The paging part of <c>GET /api/recipes</c>: <c>limit</c> (1 to <see cref="RecipePageService.MaxLimit"/>)
/// and <c>continuation</c> (a previous page's <c>continuationToken</c>). Both are untrusted query
/// values, checked here before anything else sees them: each at most once, <c>limit</c> digits
/// only, <c>continuation</c> bounded in length and only with a <c>limit</c>. What a continuation
/// token holds is checked later, against the user and filters (<see cref="RecipePageToken"/>).
/// </summary>
internal sealed record ListPaging(int Limit, string? Continuation)
{
    public const string LimitParameter = "limit";
    public const string ContinuationParameter = "continuation";

    public static readonly string InvalidLimitMessage =
        $"limit must be a whole number from 1 to {RecipePageService.MaxLimit}.";

    public const string ContinuationWithoutLimitMessage =
        "continuation must be sent with limit.";

    /// <summary>
    /// Null <see cref="Paging"/> and no error: no <c>limit</c>, the unpaged list. Otherwise the
    /// paging, or the 400 to answer with.
    /// </summary>
    public static (ListPaging? Paging, IResult? Error) Parse(IQueryCollection query)
    {
        var limits = query[LimitParameter];
        var continuations = query[ContinuationParameter];
        if (limits.Count == 0)
        {
            return continuations.Count == 0
                ? (null, null)
                : (null, ApiResults.Error(StatusCodes.Status400BadRequest, ContinuationWithoutLimitMessage));
        }

        if (limits.Count != 1 || !TryParseLimit(limits[0], out var limit))
        {
            return (null, ApiResults.Error(StatusCodes.Status400BadRequest, InvalidLimitMessage));
        }

        if (continuations.Count == 0)
        {
            return (new ListPaging(limit, null), null);
        }

        var continuation = continuations[0];
        if (continuations.Count != 1 || string.IsNullOrEmpty(continuation) || continuation.Length > RecipePageToken.MaxLength)
        {
            return (null, ApiResults.Error(StatusCodes.Status400BadRequest, RecipePageService.InvalidContinuationMessage));
        }

        return (new ListPaging(limit, continuation), null);
    }

    private static bool TryParseLimit(string? text, out int limit)
    {
        limit = 0;
        return text is { Length: > 0 and <= 3 }
            && text.All(char.IsAsciiDigit)
            && int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out limit)
            && limit is >= 1 and <= RecipePageService.MaxLimit;
    }
}
