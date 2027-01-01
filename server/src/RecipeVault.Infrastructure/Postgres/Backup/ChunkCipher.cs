using System.Buffers.Binary;
using System.Security.Cryptography;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>What a chunk is. The end mark is the last one, and a file without it was cut off.</summary>
internal enum ChunkKind : byte
{
    Data = 0,
    End = 1,
}

/// <summary>
/// AES-256-GCM for the chunks of one file, in their order. In the file each is its kind (1 byte), its length
/// (4 bytes), the encrypted bytes and the tag. The tag also covers the chunk's number, its kind and the
/// start of the file, so a chunk that was changed, moved, left out or taken from another file does not open.
/// <para>
/// The number is the nonce as well. That is safe because each file has a random key of its own, used once
/// for writing, so no nonce comes back under the same key.
/// </para>
/// </summary>
internal sealed class ChunkCipher(byte[] fileKey, byte[] preambleHash) : IDisposable
{
    public const int KeyBytes = 32;
    public const int TagBytes = 16;
    public const int FrameBytes = 1 + sizeof(int);

    /// <summary>The most in one chunk, before and after encryption.</summary>
    public const int MaxBytes = 64 * 1024;

    private const int NonceBytes = 12;

    private readonly AesGcm _aes = new(fileKey, TagBytes);
    private readonly byte[] _nonce = new byte[NonceBytes];
    private readonly byte[] _bound = [.. preambleHash, .. new byte[sizeof(long) + 1]];
    private long _number;

    public void Encrypt(ChunkKind kind, ReadOnlySpan<byte> plain, Span<byte> encrypted, Span<byte> tag)
    {
        Next(kind);
        _aes.Encrypt(_nonce, plain, encrypted, tag, _bound);
    }

    /// <exception cref="BackupException">Damaged: this is not the chunk that was written in this place.</exception>
    public void Decrypt(ChunkKind kind, ReadOnlySpan<byte> encrypted, ReadOnlySpan<byte> tag, Span<byte> plain)
    {
        Next(kind);
        try
        {
            _aes.Decrypt(_nonce, encrypted, tag, plain, _bound);
        }
        catch (AuthenticationTagMismatchException error)
        {
            // Not swallowed: rethrown as what it means for the reader of a backup, with the original inside.
            throw BackupException.Damaged("A part of the backup is not as it was written.", error);
        }
    }

    /// <summary>What a chunk says of itself before it is opened. False when no chunk was ever written so.</summary>
    public static bool TryReadFrame(ReadOnlySpan<byte> frame, out ChunkKind kind, out int length)
    {
        kind = (ChunkKind)frame[0];
        length = BinaryPrimitives.ReadInt32LittleEndian(frame[1..]);
        return kind is ChunkKind.Data or ChunkKind.End && length is >= 1 and <= MaxBytes;
    }

    public void Dispose() => _aes.Dispose();

    private void Next(ChunkKind kind)
    {
        BinaryPrimitives.WriteInt64LittleEndian(_nonce.AsSpan(NonceBytes - sizeof(long)), _number);
        BinaryPrimitives.WriteInt64LittleEndian(_bound.AsSpan(preambleHash.Length), _number);
        _bound[^1] = (byte)kind;
        _number++;
    }
}
