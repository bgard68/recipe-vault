using System.Buffers;
using System.Diagnostics.CodeAnalysis;
using System.Text.Json;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// Reads a JSON request body, refusing it once it passes a size limit. A declared Content-Length
/// over the limit is refused before anything is read; otherwise reading stops as soon as the limit
/// is passed, so an oversized body is never buffered or parsed in full.
/// </summary>
internal static class JsonBodyReader
{
    public const string InvalidJsonMessage = "Invalid JSON body.";

    public static string TooLargeMessage(int maxBytes) => $"Request body is larger than {maxBytes} bytes.";

    public static async Task<JsonBodyResult> ReadAsync(HttpRequest request, int maxBytes, CancellationToken cancellationToken)
    {
        if (request.ContentLength > maxBytes)
        {
            return JsonBodyResult.Failed(StatusCodes.Status413PayloadTooLarge, TooLargeMessage(maxBytes));
        }

        // One byte of headroom: reading maxBytes + 1 bytes proves the body is too large.
        var capacity = maxBytes + 1;
        var buffer = ArrayPool<byte>.Shared.Rent(capacity);
        try
        {
            var total = 0;
            while (true)
            {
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
            return JsonBodyResult.Ok(JsonSerializer.Deserialize<JsonElement>(utf8));
        }
        catch (JsonException)
        {
            // JsonException is the parser's answer to an empty, truncated or malformed body (and to
            // invalid UTF-8): the caller's mistake, answered with a 400. Anything else is unexpected
            // and is left to the global exception handler.
            return JsonBodyResult.Failed(StatusCodes.Status400BadRequest, InvalidJsonMessage);
        }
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
