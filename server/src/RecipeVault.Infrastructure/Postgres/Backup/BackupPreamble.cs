using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text.Json;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// What a backup says about itself without the private key. Nothing of anybody's: how much there is, and
/// <paramref name="Fingerprint"/>, a number that differs when any document does (<see cref="BackupSql.Summary"/>).
/// </summary>
internal sealed record BackupHeader(DateTimeOffset CreatedAt, long Documents, long Bytes, string Fingerprint, string KeyId);

/// <summary>
/// The start of a backup file, before the encrypted chunks: a mark, the format's number, the header as JSON
/// and the file's own key, which only the private key opens. Every chunk is bound to <paramref name="Hash"/>,
/// the SHA-256 of all of it, so no byte here can be changed without the restore noticing.
/// </summary>
internal sealed record BackupPreamble(BackupHeader Header, byte[] WrappedKey, byte[] Hash)
{
    private const int MaxHeaderBytes = 4096;
    private const int MaxWrappedKeyBytes = 2048;

    /// <summary>The last byte is the format's number. A change to the format takes the next one.</summary>
    private static ReadOnlySpan<byte> Mark => "RVBACKUP\u0001"u8;

    public static async Task<BackupPreamble> WriteAsync(Stream file, BackupHeader header, byte[] wrappedKey, CancellationToken cancellationToken)
    {
        var json = JsonSerializer.SerializeToUtf8Bytes(header);
        byte[] bytes = [.. Mark, .. Length(json), .. json, .. Length(wrappedKey), .. wrappedKey];
        await file.WriteAsync(bytes, cancellationToken);
        return new BackupPreamble(header, wrappedKey, SHA256.HashData(bytes));
    }

    /// <summary>Reads it and leaves <paramref name="file"/> at the first chunk.</summary>
    /// <exception cref="BackupException">Damaged: this is not the start of a backup.</exception>
    public static async Task<BackupPreamble> ReadAsync(Stream file, CancellationToken cancellationToken)
    {
        try
        {
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            var mark = await ReadAsync(file, Mark.Length, hash, cancellationToken);
            if (!mark.AsSpan().SequenceEqual(Mark))
            {
                throw BackupException.Damaged("The file is not a RecipeVault backup, or is of another version.");
            }

            var json = await ReadPartAsync(file, MaxHeaderBytes, hash, cancellationToken);
            var wrappedKey = await ReadPartAsync(file, MaxWrappedKeyBytes, hash, cancellationToken);
            var header = JsonSerializer.Deserialize<BackupHeader>(json);
            return header is { Documents: >= 0, Bytes: >= 0, Fingerprint: not null, KeyId: not null }
                ? new BackupPreamble(header, wrappedKey, hash.GetHashAndReset())
                : throw BackupException.Damaged("The start of the backup cannot be read.");
        }
        catch (Exception error) when (error is EndOfStreamException or JsonException)
        {
            // Not swallowed: rethrown as what it means for the reader of a backup, with the original inside.
            throw BackupException.Damaged("The start of the backup cannot be read.", error);
        }
    }

    private static byte[] Length(byte[] part)
    {
        var length = new byte[sizeof(int)];
        BinaryPrimitives.WriteInt32LittleEndian(length, part.Length);
        return length;
    }

    private static async Task<byte[]> ReadPartAsync(Stream file, int max, IncrementalHash hash, CancellationToken cancellationToken)
    {
        var length = BinaryPrimitives.ReadInt32LittleEndian(await ReadAsync(file, sizeof(int), hash, cancellationToken));
        return length > 0 && length <= max
            ? await ReadAsync(file, length, hash, cancellationToken)
            : throw BackupException.Damaged("The start of the backup cannot be read.");
    }

    private static async Task<byte[]> ReadAsync(Stream file, int count, IncrementalHash hash, CancellationToken cancellationToken)
    {
        var bytes = new byte[count];
        await file.ReadExactlyAsync(bytes, cancellationToken);
        hash.AppendData(bytes);
        return bytes;
    }
}
