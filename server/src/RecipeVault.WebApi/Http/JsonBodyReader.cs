using System.Buffers;
using System.Diagnostics.CodeAnalysis;
using System.Text.Json;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// Reads a JSON request body, refusing it once it passes a size limit. A declared Content-Length
/// over the limit is refused before anything is read; otherwise reading stops as soon as the limit
/// is passed, so an oversized body is never buffered or parsed in full. The buffer grows as bytes
/// arrive, so a request holds memory for what it has sent, not for the limit or for the length it
/// declared.
/// </summary>
internal static class JsonBodyReader
{
    public const string InvalidJsonMessage = "Invalid JSON body.";

    /// <summary>The first buffer: enough for an ordinary recipe (a few KB) without growing.</summary>
    internal const int InitialBufferBytes = 16 * 1024;

    public static string TooLargeMessage(int maxBytes) => $"Request body is larger than {maxBytes} bytes.";

    public static async Task<JsonBodyResult> ReadAsync(HttpRequest request, int maxBytes, CancellationToken cancellationToken)
    {
        if (request.ContentLength > maxBytes)
        {
            return JsonBodyResult.Failed(StatusCodes.Status413PayloadTooLarge, TooLargeMessage(maxBytes));
        }

        // One byte of headroom: reading maxBytes + 1 bytes proves the body is too large.
        var maxCapacity = maxBytes + 1;
        var capacity = Math.Min(InitialBufferBytes, maxCapacity);
        var buffer = ArrayPool<byte>.Shared.Rent(capacity);
        try
        {
            var total = 0;
            while (true)
            {
                if (total == capacity)
                {
                    // Full, and total <= maxBytes here, so there is room to grow. Doubling keeps
                    // the copying in proportion to the body's size.
                    capacity = Math.Min(capacity * 2, maxCapacity);
                    var larger = ArrayPool<byte>.Shared.Rent(capacity);
                    buffer.AsSpan(0, total).CopyTo(larger);
                    ArrayPool<byte>.Shared.Return(buffer);
                    buffer = larger;
                }

                var read = await request.Body.ReadAsync(buffer.AsMemory(total, capacity - total), cancellationToken);
                if (read == 0)
                {
                    break;
                }

                total += read;
                if (total > maxBytes)
                {
                    return JsonBodyResult.Failed(StatusCodes.Status413PayloadTooLarge, TooLargeMessage(maxBytes));
                }
            }

            return Parse(buffer.AsSpan(0, total));
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }

    private static JsonBodyResult Parse(ReadOnlySpan<byte> utf8)
    {
        try
        {
            // Deserializing to JsonElement copies the data, so the pooled buffer can be returned.
            var body = JsonSerializer.Deserialize<JsonElement>(utf8);
            return EveryStringIsText(utf8)
                ? JsonBodyResult.Ok(body)
                : JsonBodyResult.Failed(StatusCodes.Status400BadRequest, InvalidJsonMessage);
        }
        catch (JsonException)
        {
            // JsonException is the parser's answer to an empty, truncated or malformed body: the
            // caller's mistake, answered with a 400. Anything else is unexpected and is left to the
            // global exception handler.
            return JsonBodyResult.Failed(StatusCodes.Status400BadRequest, InvalidJsonMessage);
        }
    }

    /// <summary>
    /// Whether every string and property name in the (already parsed) body can be read as text.
    /// The parser does not look inside strings, so an unpaired surrogate (<c>"\ud83c"</c>) or
    /// bytes that are not UTF-8 pass it, and throw only when the string is read. Checked here,
    /// once for the whole body, so no code that reads the body has to expect that.
    /// </summary>
    private static bool EveryStringIsText(ReadOnlySpan<byte> utf8)
    {
        var reader = new Utf8JsonReader(utf8);
        while (reader.Read())
        {
            if (reader.TokenType is not (JsonTokenType.String or JsonTokenType.PropertyName))
            {
                continue;
            }

            try
            {
                _ = reader.GetString();
            }
            catch (InvalidOperationException)
            {
                // On a string or property-name token (checked above) GetString throws this only for
                // text that is not valid UTF-8 or UTF-16: the caller's mistake, reported as a 400.
                return false;
            }
        }

        return true;
    }
}

/// <summary>The parsed body, or the 4xx response to send instead.</summary>
internal readonly record struct JsonBodyResult(JsonElement Body, IResult? Error)
{
    [MemberNotNullWhen(false, nameof(Error))]
    public bool IsOk => Error is null;

    public static JsonBodyResult Ok(JsonElement body) => new(body, null);

    public static JsonBodyResult Failed(int statusCode, string message) => new(default, ApiResults.Error(statusCode, message));
}
