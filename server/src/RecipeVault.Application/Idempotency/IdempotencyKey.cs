using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RecipeVault.Application.Idempotency;

/// <summary>Which keyed write a key belongs to: the same key on create and on import are two keys.</summary>
public enum IdempotentOperation
{
    Create,
    Import,
}

/// <summary>
/// The rules for an <c>Idempotency-Key</c>, after the IETF draft "The Idempotency-Key HTTP Header
/// Field" (draft-ietf-httpapi-idempotency-key-header, an Internet-Draft, not an RFC): which keys
/// are accepted, and the values derived from one. Everything derived is a SHA-256 hash, so the
/// key itself -- caller input -- is never stored, logged or used as a document id.
/// </summary>
public static partial class IdempotencyKey
{
    public const int MinLength = 16;

    public const int MaxLength = 64;

    /// <summary>Prefix of every key record's id; no recipe id can start with it.</summary>
    public const string RecordIdPrefix = "idem-";

    /// <summary>16 to 64 letters, digits, '-' or '_' (what the web client generates: a UUID or 32 hex digits).</summary>
    // \z, not $: '$' also matches before a final newline, which would let "key\n" through.
    [GeneratedRegex(@"^[A-Za-z0-9_-]{16,64}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Format();

    public static bool IsValid(string? key) => key is not null && Format().IsMatch(key);

    /// <summary>
    /// The key record's id: <c>idem-</c> and the hex SHA-256 of user, operation and key. Scoped by
    /// user and operation, so two users (or a create and an import) with the same key never meet.
    /// '|' cannot occur in a valid key or an operation name, so the joined text is unambiguous.
    /// </summary>
    public static string RecordId(string userId, IdempotentOperation operation, string key) =>
        RecordIdPrefix + Convert.ToHexStringLower(Sha256($"{userId}|{OperationName(operation)}|{key}"));

    /// <summary>
    /// The fingerprint of the request (the draft's "fingerprint", section 2.4): the hex SHA-256 of
    /// the parsed input serialized as JSON. Hashing the parsed input rather than the raw bytes means
    /// a retry that re-serializes the same values (other whitespace or property order) still
    /// matches, while any change to a value does not.
    /// </summary>
    public static string RequestHash<T>(T canonicalInput) =>
        Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(canonicalInput)));

    /// <summary>
    /// The ids a keyed request gives what it creates, in the order the builder asks for them (each
    /// recipe's id, then its new ingredient ids): GUID-formatted from SHA-256 of user, operation,
    /// key, request fingerprint and a counter, so every attempt of the same request writes the
    /// same ids and a create-only write can tell a repeat. The fingerprint is included so that once
    /// the key record has expired, reusing the key with a different body makes new recipes
    /// instead of colliding with the old ones. Version 8 (RFC 9562 "custom") GUIDs.
    /// </summary>
    public static Func<string> IdSequence(string userId, IdempotentOperation operation, string key, string requestHash)
    {
        var prefix = $"{userId}|{OperationName(operation)}|{key}|{requestHash}|";
        var counter = 0;
        return () => DerivedGuid(prefix + counter++.ToString(System.Globalization.CultureInfo.InvariantCulture));
    }

    public static string OperationName(IdempotentOperation operation) => operation switch
    {
        IdempotentOperation.Create => "create",
        IdempotentOperation.Import => "import",
        _ => throw new ArgumentOutOfRangeException(nameof(operation), operation, "Unknown keyed operation."),
    };

    private static string DerivedGuid(string text)
    {
        Span<byte> bytes = stackalloc byte[16];
        Sha256(text).AsSpan(0, 16).CopyTo(bytes);

        // Version 8 in the high nibble of byte 6, RFC 9562 variant (10xx) in byte 8.
        bytes[6] = (byte)((bytes[6] & 0x0F) | 0x80);
        bytes[8] = (byte)((bytes[8] & 0x3F) | 0x80);
        return new Guid(bytes, bigEndian: true).ToString();
    }

    private static byte[] Sha256(string text) => SHA256.HashData(Encoding.UTF8.GetBytes(text));
}
