using System.Security.Cryptography;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// A backup opened with the private key, which only happens on the owner's PC. Nobody else can write to the
/// file while it is open, so what was checked is what is restored.
/// </summary>
internal sealed class BackupFile : IAsyncDisposable
{
    private readonly FileStream _file;
    private readonly BackupPreamble _preamble;
    private readonly byte[] _fileKey;
    private readonly long _firstChunk;

    private BackupFile(FileStream file, BackupPreamble preamble, byte[] fileKey)
    {
        _file = file;
        _preamble = preamble;
        _fileKey = fileKey;
        _firstChunk = file.Position;
    }

    public BackupHeader Header => _preamble.Header;

    /// <exception cref="BackupException">WrongKey, or Damaged: the start of the file does not open.</exception>
    public static async Task<BackupFile> OpenAsync(string path, RSA privateKey, CancellationToken cancellationToken)
    {
        var file = BackupFolder.Open(path);
        try
        {
            var preamble = await BackupPreamble.ReadAsync(file, cancellationToken);
            return new BackupFile(file, preamble, Unwrap(preamble, privateKey));
        }
        catch
        {
            await file.DisposeAsync();
            throw;
        }
    }

    /// <summary>
    /// Gives the documents, as the database wrote them, to <paramref name="documents"/>. Can be done again.
    /// They are all there and unchanged only if this returns.
    /// </summary>
    public Task<PayloadDigest> ReadAsync(Stream documents, CancellationToken cancellationToken)
    {
        _file.Position = _firstChunk;
        return BackupPayload.ReadAsync(_file, _fileKey, _preamble, documents, cancellationToken);
    }

    public ValueTask DisposeAsync()
    {
        CryptographicOperations.ZeroMemory(_fileKey);
        return _file.DisposeAsync();
    }

    private static byte[] Unwrap(BackupPreamble preamble, RSA privateKey)
    {
        if (preamble.Header.KeyId != BackupPublicKey.IdOf(privateKey))
        {
            throw new BackupException(BackupProblem.WrongKey, "The backup was made for another key pair.");
        }

        try
        {
            var fileKey = privateKey.Decrypt(preamble.WrappedKey, RSAEncryptionPadding.OaepSHA256);
            return fileKey.Length == ChunkCipher.KeyBytes
                ? fileKey
                : throw BackupException.Damaged("The backup's own key is not as it was written.");
        }
        catch (CryptographicException error)
        {
            // Not swallowed: rethrown as what it means for the reader of a backup, with the original inside.
            throw BackupException.Damaged("The backup's own key is not as it was written.", error);
        }
    }
}
