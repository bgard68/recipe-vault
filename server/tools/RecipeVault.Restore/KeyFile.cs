using System.Security.Cryptography;
using RecipeVault.Infrastructure.Postgres.Backup;

namespace RecipeVault.Restore;

/// <summary>The private key on the owner's PC: a PEM file that only its passphrase opens.</summary>
internal static class KeyFile
{
    public const int MinPassphraseLength = 12;

    /// <summary>Slows down whoever has the file and guesses. Opening it once takes a fraction of a second.</summary>
    private const int Rounds = 600_000;

    /// <summary>Makes a key pair, stores it at <paramref name="path"/> and returns the public key. Never overwrites a file.</summary>
    public static async Task<string> CreateAsync(string path, string passphrase, CancellationToken cancellationToken)
    {
        if (passphrase.Length < MinPassphraseLength)
        {
            throw new ToolException($"The passphrase has to be at least {MinPassphraseLength} characters long.");
        }

        using var pair = RSA.Create(BackupPublicKey.MinBits);
        var pem = pair.ExportEncryptedPkcs8PrivateKeyPem(
            passphrase, new PbeParameters(PbeEncryptionAlgorithm.Aes256Cbc, HashAlgorithmName.SHA256, Rounds));
        await using (var file = BackupFolder.CreateFile(path))
        {
            await using var writer = new StreamWriter(file);
            await writer.WriteAsync(pem.AsMemory(), cancellationToken);
        }

        // Opened once as a restore will, because a key that does not open is only missed when it is too late.
        using var stored = await OpenAsync(path, passphrase, cancellationToken);
        return BackupPublicKey.IdOf(stored) == BackupPublicKey.IdOf(pair)
            ? BackupPublicKey.Export(pair)
            : throw new ToolException("The private key was not stored as it was made. Delete the file and try again.");
    }

    public static async Task<RSA> OpenAsync(string path, string passphrase, CancellationToken cancellationToken)
    {
        var pem = await File.ReadAllTextAsync(path, cancellationToken);
        var key = RSA.Create();
        try
        {
            key.ImportFromEncryptedPem(pem, passphrase);
            return key;
        }
        catch (Exception error) when (error is CryptographicException or ArgumentException)
        {
            // What a wrong passphrase, or a file that is no such key, gives. Without the original: it is of no
            // help to the reader, and this text is all the tool prints.
            key.Dispose();
            throw new ToolException("The private key does not open: the passphrase is wrong, or the file is not one that new-key made.");
        }
    }
}
