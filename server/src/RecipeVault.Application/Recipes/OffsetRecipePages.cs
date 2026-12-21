using System.Globalization;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// Pages over <see cref="IRecipeRepository.ListVersionedByUserAsync"/> by offset, for the stores
/// that hold a user's recipes in memory or one local file (the local-file store and the test
/// fake). Each page reads the user's whole list, filters it with the same
/// <see cref="RecipeQuery.Apply"/> as the unpaged list, and returns one slice; the token is the
/// offset of the next slice as a decimal number. A recipe added or removed between pages shifts the
/// offsets, so a walk over a list that changes meanwhile may repeat or miss one; over a list that
/// does not change, every recipe comes exactly once.
/// </summary>
public sealed class OffsetRecipePages(IRecipeRepository repository) : IRecipePageReader
{
    /// <summary>Largest offset accepted back: far past any list (the per-user cap is 1000).</summary>
    public const int MaxOffset = 1_000_000;

    public async Task<RecipePage?> ReadPageAsync(
        string userId,
        RecipeQuery query,
        int limit,
        string? storeToken,
        CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        var offset = 0;
        if (storeToken is not null && !TryParseOffset(storeToken, out offset))
        {
            return null;
        }

        var matching = query.Apply(await repository.ListVersionedByUserAsync(userId, cancellationToken));
        var page = matching.Skip(offset).Take(limit).ToList();
        var next = offset + page.Count;
        return new RecipePage(
            page,
            page.Count == limit && next < matching.Count ? next.ToString(CultureInfo.InvariantCulture) : null);
    }

    /// <summary>Digits only (no sign, spaces or exponent), 1 to <see cref="MaxOffset"/>: an offset this class issued.</summary>
    private static bool TryParseOffset(string token, out int offset)
    {
        offset = 0;
        if (token.Length is 0 or > 7 || !token.All(char.IsAsciiDigit))
        {
            return false;
        }

        return int.TryParse(token, NumberStyles.None, CultureInfo.InvariantCulture, out offset)
            && offset is > 0 and <= MaxOffset;
    }
}
