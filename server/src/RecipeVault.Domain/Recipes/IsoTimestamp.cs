using System.Globalization;

namespace RecipeVault.Domain.Recipes;

/// <summary>
/// Formats instants exactly like JavaScript's <c>Date.prototype.toISOString</c>
/// (<c>2025-01-12T08:00:00.000Z</c>), the format every stored recipe already uses.
/// </summary>
public static class IsoTimestamp
{
    public static string Format(DateTimeOffset instant) =>
        instant.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
}
