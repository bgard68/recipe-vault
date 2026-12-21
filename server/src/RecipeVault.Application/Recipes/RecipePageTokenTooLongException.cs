using System.Globalization;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// The store issued a continuation token too long to hand to a client
/// (over <see cref="RecipePageToken.MaxLength"/>). Thrown only as the
/// <see cref="Exception.InnerException"/> of a <see cref="RecipeStoreException"/>, so the page is a
/// 503 and the numbers reach the log. It carries the sizes only, never the token: the token is the
/// store's position in one user's list and is never logged.
/// </summary>
public sealed class RecipePageTokenTooLongException : Exception
{
    public RecipePageTokenTooLongException(int tokenLength, int maxLength, int limit)
        : base(string.Create(
            CultureInfo.InvariantCulture,
            $"The store issued a continuation token of {tokenLength} characters, too long to hand to a client (RecipePageToken.MaxLength is {maxLength}; page limit {limit})."))
    {
        TokenLength = tokenLength;
        MaxLength = maxLength;
        Limit = limit;
    }

    /// <summary>Length of the store's token, in characters.</summary>
    public int TokenLength { get; }

    /// <summary>The cap it went over: <see cref="RecipePageToken.MaxLength"/> when thrown.</summary>
    public int MaxLength { get; }

    /// <summary>The page size the request asked for.</summary>
    public int Limit { get; }
}
