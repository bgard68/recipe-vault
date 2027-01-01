using System.Buffers.Binary;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Encrypts what is written to it, chunk by chunk, into <paramref name="file"/>. Only asynchronously. What
/// is written has no end mark, and so is no backup, until <see cref="CompleteAsync"/>.
/// </summary>
internal sealed class ChunkWriteStream(Stream file, ChunkCipher cipher, long maxBytes) : Stream
{
    private readonly byte[] _plain = new byte[ChunkCipher.MaxBytes];
    private readonly byte[] _chunk = new byte[ChunkCipher.FrameBytes + ChunkCipher.MaxBytes + ChunkCipher.TagBytes];
    private int _filled;
    private long _written;

    public override bool CanRead => false;

    public override bool CanSeek => false;

    public override bool CanWrite => true;

    public override long Length => throw new NotSupportedException();

    public override long Position
    {
        get => throw new NotSupportedException();
        set => throw new NotSupportedException();
    }

    public override async ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
    {
        while (!buffer.IsEmpty)
        {
            if (_filled == _plain.Length)
            {
                await WriteDataAsync(cancellationToken);
            }

            var count = Math.Min(buffer.Length, _plain.Length - _filled);
            buffer[..count].CopyTo(_plain.AsMemory(_filled));
            _filled += count;
            buffer = buffer[count..];
        }
    }

    public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
        WriteAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

    /// <summary>Writes what is left and then the end mark, which holds <paramref name="end"/>.</summary>
    public async Task CompleteAsync(byte[] end, CancellationToken cancellationToken)
    {
        if (_filled > 0)
        {
            await WriteDataAsync(cancellationToken);
        }

        await WriteChunkAsync(ChunkKind.End, end, cancellationToken);
    }

    /// <summary>Does nothing: a chunk is written when it is full, and the last one by <see cref="CompleteAsync"/>.</summary>
    public override void Flush()
    {
    }

    public override Task FlushAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

    public override void SetLength(long value) => throw new NotSupportedException();

    private async Task WriteDataAsync(CancellationToken cancellationToken)
    {
        await WriteChunkAsync(ChunkKind.Data, _plain.AsMemory(0, _filled), cancellationToken);
        _filled = 0;
    }

    private async Task WriteChunkAsync(ChunkKind kind, ReadOnlyMemory<byte> plain, CancellationToken cancellationToken)
    {
        var size = ChunkCipher.FrameBytes + plain.Length + ChunkCipher.TagBytes;
        _written += size;
        if (_written > maxBytes)
        {
            throw new BackupException(BackupProblem.TooLarge, "One backup is larger than Backup:MaxTotalMegabytes allows for all of them.");
        }

        _chunk[0] = (byte)kind;
        BinaryPrimitives.WriteInt32LittleEndian(_chunk.AsSpan(1), plain.Length);
        cipher.Encrypt(
            kind,
            plain.Span,
            _chunk.AsSpan(ChunkCipher.FrameBytes, plain.Length),
            _chunk.AsSpan(ChunkCipher.FrameBytes + plain.Length, ChunkCipher.TagBytes));
        await file.WriteAsync(_chunk.AsMemory(0, size), cancellationToken);
    }
}
