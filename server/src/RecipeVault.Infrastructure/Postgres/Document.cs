namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// A document to store. <paramref name="Body"/> is its JSON as <see cref="RecipeJson"/> writes it,
/// <paramref name="SortKey"/> what its kind is listed by (newest first), <paramref name="Data"/> a picture,
/// which is then not in the body, and <paramref name="ExpiresAt"/> when it ends by itself.
/// </summary>
internal sealed record DocumentWrite(
    string Id, string DocType, string Body, string SortKey = "", byte[]? Data = null, DateTimeOffset? ExpiresAt = null)
{
    /// <summary>The version it is stored at: a new one for each of these, so make a new one for each write.</summary>
    public string Version { get; init; } = $"\"{Guid.NewGuid():N}\"";
}

/// <summary>A stored document. <paramref name="Data"/> is only read where the method's name says so.</summary>
internal sealed record DocumentRow(
    string Id, string DocType, string Body, string SortKey, string Version, DateTimeOffset? ExpiresAt, byte[]? Data = null);

/// <summary>A document that is there and locked: <paramref name="Row"/>, or null when it is at another version than asked for.</summary>
internal sealed record LockedDocument(DocumentRow? Row);

/// <summary>Where the next page of a list starts: after the document with this sort key and id.</summary>
internal readonly record struct DocumentPosition(string SortKey, string Id);

/// <summary>The kinds of document (the <c>doc_type</c> column). A recipe's own JSON does not name its kind; the others' do.</summary>
internal static class DocumentTypes
{
    public const string Recipe = "recipe";
}

/// <summary>
/// Text from a request's path can hold what PostgreSQL's text cannot: U+0000, or half a surrogate pair. No
/// stored document has such an id, so a read of one finds nothing, and a write of one is refused.
/// </summary>
internal static class PostgresText
{
    public static bool CanStore(string text)
    {
        for (var i = 0; i < text.Length; i++)
        {
            if (char.IsHighSurrogate(text[i]) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
            {
                i++;
            }
            else if (text[i] == '\0' || char.IsSurrogate(text[i]))
            {
                return false;
            }
        }

        return true;
    }
}
