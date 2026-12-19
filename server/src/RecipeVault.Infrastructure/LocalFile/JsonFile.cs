using System.Text.Json;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// The local store's file handling, shared by the recipe file and the samples-marker sidecar:
/// "open if it exists" and crash-safe whole-file writes.
/// </summary>
internal static class JsonFile
{
    /// <summary>The file opened for reading, or null when it (or its folder) does not exist yet.</summary>
    public static FileStream? OpenIfExists(string path)
    {
        try
        {
            return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, bufferSize: 4096, useAsync: true);
        }
        catch (IOException error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            // Only a missing file (or its missing folder) means "nothing stored yet", which the
            // caller answers with its first-run value. Every other failure -- access denied, a
            // locked file -- is not caught here and propagates, because starting over would
            // overwrite data that exists.
            return null;
        }
    }

    /// <summary>
    /// Writes <paramref name="value"/> to a temporary file and swaps it in, so a crash mid-write
    /// cannot leave a truncated file behind (which the next read would then refuse as corrupt).
    /// </summary>
    public static async Task WriteAtomicAsync<T>(string path, T value, JsonSerializerOptions options, CancellationToken cancellationToken)
    {
        var directory = Path.GetDirectoryName(Path.GetFullPath(path))!;
        Directory.CreateDirectory(directory);

        var temporary = path + ".tmp";
        await using (var stream = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None, bufferSize: 4096, useAsync: true))
        {
            await JsonSerializer.SerializeAsync(stream, value, options, cancellationToken);
        }

        File.Move(temporary, path, overwrite: true);
    }
}
