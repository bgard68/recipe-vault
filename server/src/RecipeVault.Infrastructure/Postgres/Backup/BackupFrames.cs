using System.Collections.Concurrent;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Whether a backup file is there to its end, which can be told without the key: every chunk says how long it
/// is, and the last one is the end mark. So a file that was cut off, or only partly copied, is found out. That a byte
/// in the middle is another one is not: only the restore tool, which has the key, finds that.
/// </summary>
internal static class BackupFrames
{
    /// <summary>
    /// The files that were found whole, with their size and time, so that each is walked once in the life of
    /// the app and not at every look: a walk takes a read for every 64 KB. One is added a day.
    /// </summary>
    private static readonly ConcurrentDictionary<string, (long Length, DateTime Written)> Whole = new(StringComparer.Ordinal);

    /// <param name="file">Stands at the first chunk.</param>
    public static async Task<bool> AreWholeAsync(FileStream file, CancellationToken cancellationToken)
    {
        var state = (file.Length, File.GetLastWriteTimeUtc(file.SafeFileHandle));
        if (Whole.TryGetValue(file.Name, out var known) && known == state)
        {
            return true;
        }

        if (!await WalkAsync(file, cancellationToken))
        {
            return false;
        }

        Whole[file.Name] = state;
        return true;
    }

    private static async Task<bool> WalkAsync(FileStream file, CancellationToken cancellationToken)
    {
        var frame = new byte[ChunkCipher.FrameBytes];
        while (await file.ReadAtLeastAsync(frame, frame.Length, throwOnEndOfStream: false, cancellationToken) == frame.Length)
        {
            if (!ChunkCipher.TryReadFrame(frame, out var kind, out var length))
            {
                return false;
            }

            var next = file.Position + length + ChunkCipher.TagBytes;
            if (kind == ChunkKind.End)
            {
                return length == PayloadDigest.SizeInBytes && next == file.Length;
            }

            if (next > file.Length)
            {
                return false;
            }

            file.Position = next;
        }

        return false;
    }
}
