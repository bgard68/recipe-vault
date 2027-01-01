using System.Text.Json;

namespace RecipeVault.DataCopy.CosmosDb;

/// <summary>
/// How Cosmos DB holds a document: the picture as base64 in it, and its end as <c>ttl</c>, seconds from the
/// last write (<c>_ts</c>).
/// </summary>
internal static class CosmosForm
{
    private const string DocType = "docType";

    public static CopyDocument Read(string partition, JsonElement stored)
    {
        var id = StoredJson.TextOf(stored, "id") ?? throw new CopyException("Cosmos DB returned a document without an id.");
        var version = StoredJson.TextOf(stored, "_etag") ?? throw new CopyException("Cosmos DB returned a document without an _etag.");
        var kind = KindOf(stored);
        try
        {
            return new CopyDocument(
                partition,
                id,
                kind,
                StoredJson.ContentOf(stored, kind),
                kind.HasPicture ? PictureOf(stored) : null,
                version,
                EndOf(stored));
        }
        catch (Exception error) when (StoredJson.IsDamage(error))
        {
            // Not swallowed: without a body it stops a copy and is a difference in a comparison.
            return new CopyDocument(partition, id, kind, Body: null, Picture: null, version, ExpiresAt: null);
        }
    }

    /// <summary>To be made anew for each attempt to store it: the time it has left is counted from then.</summary>
    public static byte[] Write(CopyDocument document, DateTimeOffset now) =>
        StoredJson.With(
            document.Body ?? throw new InvalidOperationException("A document that cannot be read is not copied."),
            writer =>
            {
                if (document.Picture is { } picture)
                {
                    writer.WriteBase64String(StoredJson.Picture, picture);
                }

                if (document.ExpiresAt is { } end)
                {
                    // Rounded up, and never 0, which Cosmos DB refuses.
                    writer.WriteNumber(StoredJson.Ttl, Math.Max(1, checked((int)Math.Ceiling((end - now).TotalSeconds))));
                }
            });

    /// <summary>A recipe is what has no <c>docType</c> at all, as in the app's own queries; one that names itself so is unknown.</summary>
    private static DocumentKind KindOf(JsonElement stored)
    {
        if (!stored.TryGetProperty(DocType, out var docType))
        {
            return DocumentKind.Recipe;
        }

        var name = docType.ValueKind == JsonValueKind.String ? docType.GetString()! : null;
        return name is null || name == DocumentKind.Recipe.Name ? throw DocumentKind.Unknown(name) : DocumentKind.Named(name);
    }

    /// <summary>One without the field has no bytes, which is what the app reads it as (PhotoDocument.Blank).</summary>
    private static byte[] PictureOf(JsonElement stored) =>
        stored.TryGetProperty(StoredJson.Picture, out var data) && data.ValueKind != JsonValueKind.Null ? data.GetBytesFromBase64() : [];

    private static DateTimeOffset? EndOf(JsonElement stored)
    {
        // -1 means never, like no ttl at all: the container has no end of its own (CosmosDocuments.CheckAsync).
        if (!stored.TryGetProperty(StoredJson.Ttl, out var ttl) || ttl.ValueKind == JsonValueKind.Null || ttl.GetInt64() == -1)
        {
            return null;
        }

        return DateTimeOffset.FromUnixTimeSeconds(checked(stored.GetProperty("_ts").GetInt64() + ttl.GetInt64()));
    }
}
