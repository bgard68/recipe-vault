namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// The decrypted bytes of the chunks in <paramref name="file"/>. Only asynchronously. It ends where the end
/// mark is, which is then in <see cref="End"/>; a file that stops before it, or goes on after it, is an error.
/// </summary>
internal sealed class ChunkReadStream(Stream file, ChunkCipher cipher) : Stream
{
    private readonly byte[] _frame = new byte[ChunkCipher.FrameBytes];
    private readonly byte[] _encrypted = new byte[ChunkCipher.MaxBytes + ChunkCipher.TagBytes];
    private readonly byte[] _plain = new byte[ChunkCipher.MaxBytes];
    private ReadOnlyMemory<byte> _rest;

    /// <summary>What the end mark holds, or null while it has not been reached.</summary>
    public byte[]? End { get; private set; }

    public override bool CanRead => true;

    public override bool CanSeek => false;

    public override bool CanWrite => false;

    public override long Length => throw new NotSupportedException();

    public override long Position
    {
        get => throw new NotSupportedException();
        set => throw new NotSupportedException();
    }

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
    {
        if (_rest.IsEmpty && End is null)
        {
            await ReadChunkAsync(cancellationToken);
        }

        var count = Math.Min(buffer.Length, _rest.Length);
        _rest[..count].CopyTo(buffer);
        _rest = _rest[count..];
        return count;
    }

    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
        ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

    /// <summary>Does nothing: there is nothing to write.</summary>
    public override void Flush()
    {
    }

    public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

    public override void SetLength(long value) => throw new NotSupportedException();

    private async Task ReadChunkAsync(CancellationToken cancellationToken)
    {
        try
        {
            await file.ReadExactlyAsync(_frame, cancellationToken);
            if (!ChunkCipher.TryReadFrame(_frame, out var kind, out var length))
            {
                throw BackupException.Damaged("A part of the backup is not as it was written.");
            }

            await file.ReadExactlyAsync(_encrypted.AsMemory(0, length + ChunkCipher.TagBytes), cancellationToken);
            cipher.Decrypt(kind, _encrypted.AsSpan(0, length), _encrypted.AsSpan(length, ChunkCipher.TagBytes), _plain.AsSpan(0, length));
            if (kind == ChunkKind.Data)
            {
                _rest = _plain.AsMemory(0, length);
                return;
            }

            if (await file.ReadAsync(_frame.AsMemory(0, 1), cancellationToken) != 0)
            {
                throw BackupException.Damaged("Something was added to the end of the backup.");
            }

            End = _plain.AsSpan(0, length).ToArray();
        }
        catch (EndOfStreamException error)
        {
            // Not swallowed: rethrown as what it means for the reader of a backup, with the original inside.
            throw BackupException.Damaged("The end of the backup is missing.", error);
        }
    }
}
