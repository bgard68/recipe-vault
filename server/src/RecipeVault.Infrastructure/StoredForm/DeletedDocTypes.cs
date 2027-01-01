namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>
/// The kinds of document a deleted recipe is kept as, and for how long. Each has that time in its
/// <c>ttl</c>, by which Cosmos DB ends it; PostgreSQL keeps the field and has the end in a column.
/// Cosmos DB counts from the last write, so none of them is ever rewritten to change a field.
/// </summary>
internal static class DeletedDocTypes
{
    public const string Header = "deleted-recipe";

    public const string Body = "deleted-body";

    public const string Photo = "deleted-photo";

    public const string Marker = "deleted-restored";

    /// <summary>30 days, in seconds.</summary>
    public const int KeptTtl = 2_592_000;

    /// <summary>24 hours, in seconds: how long the same restore again gets the same answer.</summary>
    public const int MarkerTtl = 86_400;
}
