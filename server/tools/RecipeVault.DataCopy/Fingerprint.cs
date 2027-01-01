using System.Security.Cryptography;

namespace RecipeVault.DataCopy;

/// <summary>
/// What is kept of a document to compare it with another: SHA-256 of its content in the agreed form and of
/// every byte of its picture, so that two databases are compared without holding either in memory.
/// <paramref name="Content"/> is null for a document that cannot be read.
/// </summary>
internal sealed record Fingerprint(DocumentKind Kind, string? Content, string? Picture, string Version, DateTimeOffset? ExpiresAt)
{
    public bool IsReadable => Content is not null;

    public static Fingerprint Of(CopyDocument document) => new(
        document.Kind,
        document.Body is { } body ? ContentHash(body) : null,
        document.Picture is { } picture ? Convert.ToHexString(SHA256.HashData(picture)) : null,
        document.Version,
        document.ExpiresAt);

    private static string? ContentHash(string body)
    {
        try
        {
            return Convert.ToHexString(SHA256.HashData(CanonicalJson.Of(body).Span));
        }
        catch (Exception error) when (StoredJson.IsDamage(error))
        {
            // Not swallowed: null makes it an unreadable document, which stops a copy and is a difference in a comparison.
            return null;
        }
    }
}
