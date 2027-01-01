using System.Security.Cryptography;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// The key the backups are encrypted to. Only the private key, which is never on the server, opens one.
/// </summary>
internal sealed class BackupPublicKey : IDisposable
{
    public const int MinBits = 3072;

    private const string Unusable =
        "Backup:PublicKey is not a public key that can be used. Set it to the line that RecipeVault.Restore new-key prints.";

    private const string PemLabel = "PUBLIC KEY";

    private readonly RSA _rsa;

    private BackupPublicKey(RSA rsa)
    {
        _rsa = rsa;
        Id = IdOf(rsa);
    }

    /// <summary>Names the key pair without being a secret: the SHA-256 of the public key.</summary>
    public string Id { get; }

    /// <summary>Takes what <see cref="Export"/> gives, or the same as PEM.</summary>
    /// <exception cref="BackupException">It is something else, a private key included. The message does not repeat it.</exception>
    public static BackupPublicKey Parse(string text)
    {
        var rsa = RSA.Create();
        try
        {
            var bytes = Decode(text);
            rsa.ImportSubjectPublicKeyInfo(bytes, out var read);
            if (read != bytes.Length || rsa.KeySize < MinBits)
            {
                throw new BackupException(BackupProblem.Settings, Unusable);
            }

            return new BackupPublicKey(rsa);
        }
        catch (Exception error)
        {
            rsa.Dispose();
            if (error is FormatException or CryptographicException)
            {
                // Without the original, whose message could quote a part of the setting.
                throw new BackupException(BackupProblem.Settings, Unusable);
            }

            throw;
        }
    }

    public static string IdOf(RSA key) => Convert.ToHexStringLower(SHA256.HashData(key.ExportSubjectPublicKeyInfo()));

    /// <summary>The public half of a key pair, in one line.</summary>
    public static string Export(RSA key) => Convert.ToBase64String(key.ExportSubjectPublicKeyInfo());

    public byte[] Wrap(byte[] fileKey) => _rsa.Encrypt(fileKey, RSAEncryptionPadding.OaepSHA256);

    public void Dispose() => _rsa.Dispose();

    private static byte[] Decode(string text)
    {
        if (!PemEncoding.TryFind(text, out var pem))
        {
            return Convert.FromBase64String(text);
        }

        return text[pem.Label] == PemLabel
            ? Convert.FromBase64String(text[pem.Base64Data])
            : throw new FormatException("Not a public key.");
    }
}
