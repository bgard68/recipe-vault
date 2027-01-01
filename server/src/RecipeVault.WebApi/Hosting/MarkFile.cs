using System.Globalization;
using System.Text;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// A small file that holds one time as text. As text and not as the file's own time, because setting that needs
/// to own the file on Linux, where a file that another process made can be written all the same.
/// </summary>
internal class MarkFile(string path)
{
    /// <summary>Of a UTC time in the format "O". Always the same, so a file is overwritten in place, also on a full disk.</summary>
    private const int Length = 28;

    /// <summary>How often to write when another process writes the same file at the same moment.</summary>
    private const int Attempts = 3;

    /// <summary>Null when there is no file or no time in it.</summary>
    /// <exception cref="IOException">The file cannot be used.</exception>
    /// <exception cref="UnauthorizedAccessException">The same.</exception>
    public virtual DateTimeOffset? Read()
    {
        try
        {
            // Opened for writing although nothing is written: on a disk that has become read-only the others
            // cannot tell of a change either, and then what the file says must not be relied on.
            using var file = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete);
            Span<byte> text = stackalloc byte[Length + 1];
            var read = file.ReadAtLeast(text, text.Length, throwOnEndOfStream: false);
            return read == Length && DateTimeOffset.TryParseExact(
                Encoding.ASCII.GetString(text[..read]), "O", CultureInfo.InvariantCulture, DateTimeStyles.None, out var time)
                ? time
                : null;
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            // No mark yet, or another process has removed one that it could not change. Null says so.
            return null;
        }
    }

    /// <summary>Writes the time and makes sure that it can be read back.</summary>
    /// <exception cref="IOException">The file cannot be used, or does not keep what is written.</exception>
    /// <exception cref="UnauthorizedAccessException">The file cannot be used.</exception>
    public virtual void Write(DateTimeOffset time)
    {
        var text = Encoding.ASCII.GetBytes(time.UtcDateTime.ToString("O", CultureInfo.InvariantCulture));
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        for (var attempt = 0; attempt < Attempts; attempt++)
        {
            // Open to all others, because two processes may do this at the same moment.
            using (var file = new FileStream(path, FileMode.OpenOrCreate, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete))
            {
                file.Write(text);
                file.SetLength(text.Length);
                file.Flush(flushToDisk: true);
            }

            if (Read() == time)
            {
                return;
            }
        }

        throw new IOException("The file does not keep what is written to it.");
    }

    /// <summary>No file counts as a change a moment ago, for everybody.</summary>
    /// <exception cref="IOException">The file cannot be removed.</exception>
    /// <exception cref="UnauthorizedAccessException">The same.</exception>
    public virtual void Remove() => File.Delete(path);
}
