using RecipeVault.Application.Idempotency;

namespace RecipeVault.WebApi.Http;

internal enum IdempotencyKeyKind
{
    /// <summary>No header: the request is handled exactly as it was before keys existed.</summary>
    Absent,
    Valid,
    Invalid,
}

/// <summary>
/// Reads the <c>Idempotency-Key</c> request header. The IETF draft "The Idempotency-Key HTTP Header
/// Field" (draft-ietf-httpapi-idempotency-key-header, an Internet-Draft, not an RFC) defines the
/// value as a Structured Field String, i.e. quoted; the web client sends it bare. Both are
/// accepted: one pair of surrounding double quotes is removed, and the rest must match
/// <see cref="IdempotencyKey.IsValid"/>. More than one value is invalid. The key is caller input:
/// it is never logged or echoed back.
/// </summary>
internal static class IdempotencyKeyHeader
{
    public const string Name = "Idempotency-Key";

    /// <summary>Set to "true" on a response that replays the result of an earlier request with the same key.</summary>
    public const string ReplayedHeader = "Idempotent-Replayed";

    public const string InvalidMessage =
        "Idempotency-Key must be sent once, as 16 to 64 letters, digits, '-' or '_'.";

    public static (IdempotencyKeyKind Kind, string? Key) Parse(HttpRequest request)
    {
        if (!request.Headers.TryGetValue(Name, out var values))
        {
            return (IdempotencyKeyKind.Absent, null);
        }

        if (values.Count != 1)
        {
            return (IdempotencyKeyKind.Invalid, null);
        }

        var value = values[0] ?? string.Empty;
        if (value.Length >= 2 && value[0] == '"' && value[^1] == '"')
        {
            value = value[1..^1];
        }

        return IdempotencyKey.IsValid(value) ? (IdempotencyKeyKind.Valid, value) : (IdempotencyKeyKind.Invalid, null);
    }
}
