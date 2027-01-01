using System.Text.Json;

namespace RecipeVault.DataCopy;

/// <summary>
/// One document on its way, in a form that is neither database's. <paramref name="Body"/> is its JSON without
/// what belongs to a database: the fields Cosmos DB adds, the <c>ttl</c>, and the picture, which is in
/// <paramref name="Picture"/>. Null when what is stored cannot be read as such a document.
/// </summary>
internal sealed record CopyDocument(
    string Partition, string Id, DocumentKind Kind, string? Body, byte[]? Picture, string Version, DateTimeOffset? ExpiresAt)
{
    /// <summary>What the app takes for a recipe or a deleted recipe that lacks its time (StoredDefaults, DeletedHeaderDocument).</summary>
    private const string UnknownTime = "1970-01-01T00:00:00.000Z";

    public bool IsExpiredAt(DateTimeOffset now) => ExpiresAt <= now;

    /// <summary>What PostgreSQL lists a document with this content by.</summary>
    public static string SortKeyOf(DocumentKind kind, JsonElement content)
    {
        if (kind.SortField is not { } field)
        {
            return "";
        }

        return content.TryGetProperty(field, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString()! : UnknownTime;
    }
}
