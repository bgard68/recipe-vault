namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Counts one response's bytes in the <see cref="DailyByteBudget"/>, and breaks the response off when
/// its caller's budget says so. <see cref="Caller"/> is set once the request is let in; until then the
/// bytes count for the whole app only.
/// </summary>
internal sealed class ResponseByteMeter(DailyByteBudget budget, HttpContext context)
{
    // The server leaves the body of an answer to HEAD out, so there is nothing to count.
    private readonly bool _hasNoBody = HttpMethods.IsHead(context.Request.Method);
    private bool _cut;

    public DailyByteCaller? Caller { get; set; }

    /// <summary>
    /// Counted before they are sent, so answers a slow reader leaves waiting count too. False when the
    /// bytes must be dropped: the connection is closed then, which the client sees as a failed request
    /// and not as a short answer.
    /// </summary>
    public bool TryCount(int bytes)
    {
        if (_cut)
        {
            return false;
        }

        if (_hasNoBody || bytes == 0 || budget.TryCount(Caller, bytes))
        {
            return true;
        }

        _cut = true;
        context.Abort();
        return false;
    }
}

/// <summary>A response body that asks the <see cref="ResponseByteMeter"/> about every write.</summary>
internal sealed class MeteredResponseStream(Stream inner, ResponseByteMeter meter) : Stream
{
    public override bool CanRead => false;

    public override bool CanSeek => false;

    public override bool CanWrite => true;

    public override long Length => throw new NotSupportedException();

    public override long Position
    {
        get => throw new NotSupportedException();
        set => throw new NotSupportedException();
    }

    public override void Flush() => inner.Flush();

    public override Task FlushAsync(CancellationToken cancellationToken) => inner.FlushAsync(cancellationToken);

    public override void Write(byte[] buffer, int offset, int count) => Write(buffer.AsSpan(offset, count));

    public override void Write(ReadOnlySpan<byte> buffer)
    {
        if (meter.TryCount(buffer.Length))
        {
            inner.Write(buffer);
        }
    }

    public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
        WriteAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

    public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default) =>
        meter.TryCount(buffer.Length) ? inner.WriteAsync(buffer, cancellationToken) : ValueTask.CompletedTask;

    public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

    public override void SetLength(long value) => throw new NotSupportedException();
}
