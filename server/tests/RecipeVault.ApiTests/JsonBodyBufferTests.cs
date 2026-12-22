using System.Text;
using Microsoft.AspNetCore.Http;
using RecipeVault.WebApi.Endpoints;
using RecipeVault.WebApi.Http;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// How <see cref="JsonBodyReader"/> holds a body while it arrives: a small buffer that grows with
/// the bytes received, never one the size of the limit or of the declared length up front, and the
/// same result however the body is split.
/// </summary>
public sealed class JsonBodyBufferTests
{
    private const int Limit = RecipeEndpoints.MaxUpdateBodyBytes;

    /// <summary>A JSON string that is exactly <paramref name="bytes"/> long and not the same everywhere.</summary>
    private static byte[] JsonOf(int bytes)
    {
        var text = new StringBuilder(bytes).Append('"');
        while (text.Length < bytes - 1)
        {
            text.Append((char)('a' + (text.Length * 7 / 5 % 26)));
        }

        return Encoding.ASCII.GetBytes(text.Append('"').ToString());
    }

    private static Task<JsonBodyResult> ReadAsync(Stream body, long? contentLength)
    {
        var context = new DefaultHttpContext();
        context.Request.Body = body;
        context.Request.ContentLength = contentLength;
        return JsonBodyReader.ReadAsync(context.Request, Limit, CancellationToken.None);
    }

    [Theory]
    [InlineData(200, int.MaxValue)]
    [InlineData(200, 1)]
    [InlineData(JsonBodyReader.InitialBufferBytes - 1, int.MaxValue)]
    [InlineData(JsonBodyReader.InitialBufferBytes, int.MaxValue)]
    [InlineData(JsonBodyReader.InitialBufferBytes + 1, int.MaxValue)]
    [InlineData(100_000, 1000)]
    [InlineData(Limit, int.MaxValue)]
    [InlineData(Limit, 4096)]
    public async Task A_body_up_to_the_limit_arrives_whole_however_it_is_split(int bytes, int chunk)
    {
        var json = JsonOf(bytes);
        using var body = new TrickleStream(json, chunk);

        var result = await ReadAsync(body, contentLength: null);

        Assert.True(result.IsOk);
        Assert.Equal(Encoding.ASCII.GetString(json, 1, bytes - 2), result.Body.GetString());
    }

    [Theory]
    [InlineData(int.MaxValue)]
    [InlineData(4096)]
    public async Task A_streamed_body_one_byte_over_the_limit_is_refused(int chunk)
    {
        using var body = new TrickleStream(JsonOf(Limit + 1), chunk);

        var result = await ReadAsync(body, contentLength: null);

        Assert.False(result.IsOk);
        Assert.Equal(StatusCodes.Status413PayloadTooLarge, Assert.IsAssignableFrom<IStatusCodeHttpResult>(result.Error).StatusCode);
    }

    [Theory]
    [InlineData(null)]
    [InlineData((long)Limit)]
    public async Task The_buffer_grows_only_as_bytes_arrive(long? contentLength)
    {
        using var body = new TrickleStream(JsonOf(Limit), chunk: 4096);

        Assert.True((await ReadAsync(body, contentLength)).IsOk);

        // Room for the first few KB before anything has arrived, then at most as much again as has.
        Assert.Equal((0, JsonBodyReader.InitialBufferBytes), body.Offers[0]);
        Assert.All(body.Offers, offer => Assert.InRange(offer.Room, 1, Math.Max(JsonBodyReader.InitialBufferBytes, offer.Received)));
    }

    /// <summary>
    /// A body that gives at most <c>chunk</c> bytes a read, noting at each read how much had been
    /// received and how much room the reader offered.
    /// </summary>
    private sealed class TrickleStream(byte[] content, int chunk) : MemoryStream(content, writable: false)
    {
        public List<(int Received, int Room)> Offers { get; } = [];

        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            Offers.Add(((int)Position, buffer.Length));
            return ValueTask.FromResult(Read(buffer.Span[..Math.Min(chunk, buffer.Length)]));
        }
    }
}
