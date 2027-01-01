using System.Text;
using System.Text.Json;
using Npgsql;
using RecipeVault.Infrastructure.Postgres;

namespace RecipeVault.DataCopy.PostgreSql;

/// <summary>
/// How PostgreSQL holds a document: the picture in a column of its own, and its end in <c>expires_at</c>. The
/// body of a kind that always ends still names the usual <c>ttl</c>, as the app writes it; a pending link's does
/// not (PostgresRecipeShareLookups).
/// </summary>
internal static class PostgresForm
{
    /// <summary>In the order <see cref="Read"/> takes them.</summary>
    public const string Columns = "id, doc_type, body, sort_key, version, expires_at, data";

    public static DocumentWrite Write(CopyDocument document)
    {
        var content = document.Body ?? throw new InvalidOperationException("A document that cannot be read is not copied.");
        var body = document is { ExpiresAt: not null, Kind.Ttl: { } ttl }
            ? Encoding.UTF8.GetString(StoredJson.With(content, writer => writer.WriteNumber(StoredJson.Ttl, ttl)))
            : content;
        return new DocumentWrite(document.Id, document.Kind.Name, body, SortKeyOf(document), document.Picture, document.ExpiresAt)
        {
            Version = document.Version,
        };
    }

    public static string SortKeyOf(CopyDocument document)
    {
        using var content = JsonDocument.Parse(document.Body!);
        return CopyDocument.SortKeyOf(document.Kind, content.RootElement);
    }

    public static CopyDocument Read(string partition, NpgsqlDataReader row)
    {
        var id = row.GetString(0);
        var kind = DocumentKind.Named(row.GetString(1));
        var picture = row.IsDBNull(6) ? null : row.GetFieldValue<byte[]>(6);
        return new CopyDocument(
            partition,
            id,
            kind,
            ContentOf(partition, id, kind, row.GetString(2), row.GetString(3), picture),
            picture,
            row.GetString(4),
            row.IsDBNull(5) ? null : row.GetFieldValue<DateTimeOffset>(5));
    }

    /// <summary>
    /// Null for a row that is damaged: its body is no document, or says something else than the columns the app
    /// finds and lists it by, or its picture is not where it belongs.
    /// </summary>
    private static string? ContentOf(string partition, string id, DocumentKind kind, string body, string sortKey, byte[]? picture)
    {
        try
        {
            using var document = JsonDocument.Parse(body);
            var root = document.RootElement;
            return StoredJson.TextOf(root, "id") == id
                && StoredJson.TextOf(root, "userId") == partition
                && IsOfKind(root, kind)
                && CopyDocument.SortKeyOf(kind, root) == sortKey
                && picture is not null == kind.HasPicture
                && !(kind.HasPicture && root.TryGetProperty(StoredJson.Picture, out _))
                    ? StoredJson.ContentOf(root, kind)
                    : null;
        }
        catch (Exception error) when (StoredJson.IsDamage(error))
        {
            // Not swallowed: null makes it an unreadable document, which stops a copy and is a difference in a comparison.
            return null;
        }
    }

    private static bool IsOfKind(JsonElement body, DocumentKind kind) =>
        kind == DocumentKind.Recipe ? !body.TryGetProperty("docType", out _) : StoredJson.TextOf(body, "docType") == kind.Name;
}
