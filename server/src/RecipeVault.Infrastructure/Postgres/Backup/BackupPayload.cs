using System.Buffers;
using System.Buffers.Binary;
using System.IO.Compression;
using System.Security.Cryptography;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>How many bytes went into a backup, and their SHA-256. This is what its end mark holds.</summary>
internal sealed record PayloadDigest(byte[] Sha256, long Bytes)
{
    public const int SizeInBytes = SHA256.HashSizeInBytes + sizeof(long);

    public byte[] ToBytes()
    {
        var bytes = new byte[SizeInBytes];
        Sha256.CopyTo(bytes, 0);
        BinaryPrimitives.WriteInt64LittleEndian(bytes.AsSpan(SHA256.HashSizeInBytes), Bytes);
        return bytes;
    }

    /// <summary>A record compares arrays by reference, so two digests are compared with this.</summary>
    public bool Matches(byte[]? endMark) => endMark.AsSpan().SequenceEqual(ToBytes());
}

/// <summary>
/// The documents in a backup file, on their way in and out: counted and hashed, compressed, and encrypted in
/// chunks. One small buffer at a time, whatever the size of the whole. Brotli, because at its fastest it costs
/// a small part of what gzip does on pictures, which do not get smaller anyway.
/// </summary>
internal static class BackupPayload
{
    private const int BufferBytes = 64 * 1024;

    /// <summary>Writes all of <paramref name="documents"/>, and the end mark when there is no more.</summary>
    public static async Task WriteAsync(
        Stream documents, Stream file, byte[] fileKey, BackupPreamble preamble, long maxBytes, CancellationToken cancellationToken)
    {
        using var cipher = new ChunkCipher(fileKey, preamble.Hash);
        await using var chunks = new ChunkWriteStream(file, cipher, maxBytes);
        PayloadDigest digest;
        await using (var compressed = new BrotliStream(chunks, CompressionLevel.Fastest, leaveOpen: true))
        {
            digest = await CopyAsync(documents, compressed, cancellationToken);
        }

        await chunks.CompleteAsync(digest.ToBytes(), cancellationToken);
    }

    /// <summary>
    /// Opens every chunk of <paramref name="file"/>, which stands at the first one, and gives the documents to
    /// <paramref name="documents"/>. They are all there and unchanged only if this returns.
    /// </summary>
    /// <exception cref="BackupException">Damaged: the file is not as it was written.</exception>
    public static async Task<PayloadDigest> ReadAsync(
        Stream file, byte[] fileKey, BackupPreamble preamble, Stream documents, CancellationToken cancellationToken)
    {
        using var cipher = new ChunkCipher(fileKey, preamble.Hash);
        await using var chunks = new ChunkReadStream(file, cipher);
        PayloadDigest digest;
        try
        {
            await using var plain = new BrotliStream(chunks, CompressionMode.Decompress, leaveOpen: true);
            digest = await CopyAsync(plain, documents, cancellationToken);
        }
        catch (Exception error) when (error is InvalidDataException or InvalidOperationException)
        {
            // What BrotliStream throws for data that stops too early, and for data that it cannot read.
            throw BackupException.Damaged("The documents in the backup cannot be unpacked.", error);
        }

        // The unpacking can be done before the last chunk has been read, so the end is looked for here.
        var rest = new byte[1];
        if (await chunks.ReadAsync(rest, cancellationToken) != 0 || !digest.Matches(chunks.End))
        {
            throw BackupException.Damaged("The documents in the backup are not those that were written.");
        }

        return digest;
    }

    /// <summary>Copies and hashes. Also how a restored table is compared with its backup, with nowhere to copy to.</summary>
    public static async Task<PayloadDigest> CopyAsync(Stream from, Stream to, CancellationToken cancellationToken)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = ArrayPool<byte>.Shared.Rent(BufferBytes);
        try
        {
            long bytes = 0;
            int count;
            while ((count = await from.ReadAsync(buffer, cancellationToken)) > 0)
            {
                hash.AppendData(buffer, 0, count);
                await to.WriteAsync(buffer.AsMemory(0, count), cancellationToken);
                bytes += count;
            }

            return new PayloadDigest(hash.GetHashAndReset(), bytes);
        }
        finally
        {
            // Cleared, because it held what people wrote.
            ArrayPool<byte>.Shared.Return(buffer, clearArray: true);
        }
    }
}
