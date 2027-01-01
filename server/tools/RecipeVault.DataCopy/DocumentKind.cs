using System.Text.RegularExpressions;

namespace RecipeVault.DataCopy;

/// <summary>
/// A kind of document the app stores. <paramref name="HasPicture"/>: its picture is base64 in the field
/// <c>data</c> in Cosmos DB and bytes in the column <c>data</c> in PostgreSQL. <paramref name="Ttl"/>: the
/// <c>ttl</c> the app writes into every one of them, in both databases. <paramref name="SortField"/>: the
/// field PostgreSQL keeps in <c>sort_key</c> too, to list them by.
/// </summary>
internal sealed partial record DocumentKind(string Name, bool HasPicture = false, int? Ttl = null, string? SortField = null)
{
    private const int ThirtyDays = 2_592_000;
    private const int OneDay = 86_400;

    /// <summary>Its name is only PostgreSQL's: in Cosmos DB a recipe is the one kind without a <c>docType</c>.</summary>
    public static readonly DocumentKind Recipe = new("recipe", SortField: "updatedAt");

    /// <summary>
    /// Every kind there is. A test holds this against the app's own code, so that a kind added there is not
    /// forgotten here. <c>publication-turn</c> is left out on purpose: it exists only inside a transaction.
    /// </summary>
    public static IReadOnlyList<DocumentKind> All { get; } =
    [
        Recipe,
        new("photo", HasPicture: true),
        new("user-document"),
        new("share"),
        new("share-lookup"),
        new("samples-marker"),
        new("idempotency", Ttl: OneDay),
        new("deleted-recipe", Ttl: ThirtyDays, SortField: "deletedAt"),
        new("deleted-body", Ttl: ThirtyDays),
        new("deleted-photo", HasPicture: true, Ttl: ThirtyDays),
        new("deleted-restored", Ttl: OneDay),
        new("publication"),
        new("publication-photo", HasPicture: true),
        new("builtin-links"),
    ];

    public static DocumentKind Named(string name) =>
        All.FirstOrDefault(kind => string.Equals(kind.Name, name, StringComparison.Ordinal)) ?? throw Unknown(name);

    /// <summary>A kind's name is the app's own word, but this one comes from the data, so it is only shown when it looks like one.</summary>
    public static CopyException Unknown(string? name) => new(
        $"There is a document of a kind this tool does not know{(name is not null && Word().IsMatch(name) ? $" ({name})" : "")}. Nothing is left out silently, so the run stops.");

    [GeneratedRegex("^[a-z-]{1,30}$", RegexOptions.CultureInvariant)]
    private static partial Regex Word();
}
