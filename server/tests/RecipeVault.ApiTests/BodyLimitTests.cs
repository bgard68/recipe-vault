using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.WebApi.Http;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Ported from api/test/input.test.js: bodies are refused once they pass a size limit (64 KiB for a
/// new recipe, 1 MiB for an update or an import) with a 413, a declared Content-Length over the
/// limit is refused before reading, and a streamed body stops being read at the limit.
/// </summary>
public sealed class BodyLimitTests
{
    private static async Task<(int Status, string? Error, JsonElement Body)> ReadAsync(Stream body, int maxBytes, long? contentLength = null)
    {
        var context = new DefaultHttpContext();
        context.Request.Body = body;
        context.Request.ContentLength = contentLength;
        var result = await JsonBodyReader.ReadAsync(context.Request, maxBytes, CancellationToken.None);
        if (result.IsOk)
        {
            return (200, null, result.Body);
        }

        context.RequestServices = new ServiceCollection()
            .AddLogging()
            .BuildServiceProvider();
        context.Response.Body = new MemoryStream();
        await result.Error.ExecuteAsync(context);
        context.Response.Body.Position = 0;
        var error = await JsonSerializer.DeserializeAsync<JsonElement>(context.Response.Body);
        return (context.Response.StatusCode, error.GetProperty("error").GetString(), default);
    }

    [Fact]
    public async Task A_body_within_the_limit_is_parsed()
    {
        using var body = new ChunkedStream("{\"title\":", "\"Toast\"}");
        var (status, _, json) = await ReadAsync(body, 1024);
        Assert.Equal(200, status);
        Assert.Equal("Toast", json.GetProperty("title").GetString());
    }

    [Fact]
    public async Task A_body_of_exactly_the_limit_is_accepted()
    {
        var text = "\"" + new string('x', 1022) + "\"";
        using var body = new ChunkedStream(text);
        Assert.Equal(200, (await ReadAsync(body, 1024)).Status);
    }

    [Fact]
    public async Task A_declared_content_length_over_the_limit_is_refused_before_reading()
    {
        using var body = new ChunkedStream("{}");
        var (status, error, _) = await ReadAsync(body, 1024, contentLength: 2048);

        Assert.Equal(413, status);
        Assert.Equal("Request body is larger than 1024 bytes.", error);
        Assert.Equal(0, body.Reads);
    }

    [Fact]
    public async Task A_streamed_body_over_the_limit_is_refused_and_the_rest_is_not_read()
    {
        using var body = new ChunkedStream(new string('x', 600), new string('x', 600), new string('x', 600), new string('x', 600));
        var (status, error, _) = await ReadAsync(body, 1024);

        Assert.Equal(413, status);
        Assert.Equal("Request body is larger than 1024 bytes.", error);
        Assert.True(body.ChunksStarted < 4, $"read from {body.ChunksStarted} of 4 chunks");
    }

    [Fact]
    public async Task Empty_and_malformed_bodies_are_400()
    {
        using var empty = new ChunkedStream();
        using var malformed = new ChunkedStream("{ nope");
        Assert.Equal((400, "Invalid JSON body."), Pick(await ReadAsync(empty, 1024)));
        Assert.Equal((400, "Invalid JSON body."), Pick(await ReadAsync(malformed, 1024)));

        static (int, string?) Pick((int Status, string? Error, JsonElement _) r) => (r.Status, r.Error);
    }

    [Fact]
    public async Task Endpoints_answer_an_oversized_recipe_with_413()
    {
        using var api = TestApi.LocalDev();
        var json = JsonSerializer.Serialize(new { title = "T", notes = new string('n', 64 * 1024) });

        var response = await api.Client.PostAsync("/api/recipes", new StringContent(json, Encoding.UTF8, "application/json"));

        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Request body is larger than 65536 bytes.", body.GetProperty("error").GetString());
        Assert.Empty(api.Repository.All);
    }

    [Fact]
    public async Task Endpoints_allow_imports_up_to_one_mebibyte()
    {
        using var api = TestApi.LocalDev();
        var withinRecipeLimitButLarge = JsonSerializer.Serialize(new[] { new { title = "T", notes = new string('n', 100 * 1024) } });
        var tooLarge = JsonSerializer.Serialize(new[] { new { title = "T", notes = new string('n', 1024 * 1024) } });

        var accepted = await api.Client.PostAsync("/api/recipes/import", new StringContent(withinRecipeLimitButLarge, Encoding.UTF8, "application/json"));
        var refused = await api.Client.PostAsync("/api/recipes/import", new StringContent(tooLarge, Encoding.UTF8, "application/json"));

        Assert.Equal(HttpStatusCode.Created, accepted.StatusCode);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, refused.StatusCode);
        Assert.Equal(
            "Request body is larger than 1048576 bytes.",
            (await refused.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString());
    }

    /// <summary>A request body delivered in fixed chunks, counting what the reader pulled.</summary>
    private sealed class ChunkedStream(params string[] chunks) : Stream
    {
        private readonly Queue<byte[]> _chunks = new(chunks.Select(Encoding.UTF8.GetBytes));
        private byte[]? _current;
        private int _offset;

        public int Reads { get; private set; }

        public int ChunksStarted { get; private set; }

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }

        public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

        public override int Read(Span<byte> buffer)
        {
            Reads++;
            if (_current is null || _offset == _current.Length)
            {
                if (!_chunks.TryDequeue(out _current))
                {
                    return 0;
                }

                ChunksStarted++;
                _offset = 0;
            }

            var n = Math.Min(buffer.Length, _current.Length - _offset);
            _current.AsSpan(_offset, n).CopyTo(buffer);
            _offset += n;
            return n;
        }

        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(Read(buffer.Span));

        public override void Flush() => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
