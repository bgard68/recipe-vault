using System.Buffers;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// Reads a request body of any kind, giving up once it passes a size limit. A declared Content-Length
/// over the limit is refused before anything is read; otherwise reading stops as soon as the limit is
/// passed, so an oversized body is never buffered in full. The buffer grows as bytes arrive, so a
/// request holds memory for what it has sent, not for the limit or for the length it declared.
/// </summary>
internal static class BoundedBodyReader
{
    /// <summary>The first buffer: enough for an ordinary recipe (a few KB) without growing.</summary>
    internal const int InitialBufferBytes = 16 * 1024;

    public static string TooLargeMessage(int maxBytes) => $"Request body is larger than {maxBytes} bytes.";

    /// <summary>
    /// What <paramref name="use"/> makes of the whole body, or <paramref name="tooLarge"/>'s answer. The
    /// bytes are in a pooled buffer, which is given back afterwards: copy what is to be kept.
    /// </summary>
    public static async Task<T> ReadAsync<T>(
        HttpRequest request,
        int maxBytes,
        Func<ReadOnlySpan<byte>, T> use,
        Func<T> tooLarge,
        CancellationToken cancellationToken)
    {
        if (request.ContentLength > maxBytes)
        {
            return tooLarge();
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
                    return tooLarge();
                }
            }

            return use(buffer.AsSpan(0, total));
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }
}
