using System.Globalization;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>A backup that is in place, as it describes itself.</summary>
internal sealed record StoredBackup(string Path, BackupHeader Header, long FileBytes);

/// <summary>A file named like a backup that could not be opened, and the type of the error: in use, or not allowed.</summary>
internal sealed record UnopenedFile(string Path, string Cause);

/// <summary>
/// The backups that are in place and there to their end (<see cref="BackupFrames"/>), newest first; the files with
/// such a name that are none, or are damaged; those of which nothing is known, because they could not be opened; and how many
/// backups say they were made later than now. Those were made, or are looked at, with a wrong clock. No rule
/// counts them or deletes them until the clock gets there: nobody can tell which of the two times is right.
/// </summary>
internal sealed record BackupListing(
    IReadOnlyList<StoredBackup> Backups, IReadOnlyList<string> Unreadable, IReadOnlyList<UnopenedFile> Unopened, int FromLater)
{
    public StoredBackup? Newest => Backups.Count > 0 ? Backups[0] : null;
}

/// <summary>
/// The folder with the backups. One that is being written has another ending, and gets its real name only
/// when it is whole and checked, so a file with the real ending is always a finished one.
/// </summary>
/// <param name="root">The lasting disk the folder must stay on.</param>
/// <param name="path">The folder, from <see cref="BackupDisk.Resolve"/>.</param>
/// <param name="create">Makes a new file to write to; only the tests pass their own, to let it fail.</param>
internal sealed class BackupFolder(string root, string path, Func<string, Stream>? create = null)
{
    public const string Ending = ".rvbackup";
    public const string PartialEnding = ".partial";

    /// <summary>Longer than a backup may take (<see cref="BackupTrigger.MaxTime"/>), so nobody is still writing it.</summary>
    public static readonly TimeSpan PartialIsStaleAfter = TimeSpan.FromHours(1);

    /// <summary>How far the clocks of two instances may be apart.</summary>
    private static readonly TimeSpan ClockDifference = TimeSpan.FromHours(1);

    /// <summary>Makes the folder if need be. Nothing waits or looks again for one that cannot be made.</summary>
    public void Prepare()
    {
        BackupDisk.RefuseLinks(root, path);
        Directory.CreateDirectory(path);
    }

    public async Task<BackupListing> ListAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        var backups = new List<StoredBackup>();
        var unreadable = new List<string>();
        var unopened = new List<UnopenedFile>();
        foreach (var file in Directory.EnumerateFiles(path, "*" + Ending))
        {
            try
            {
                await using var stream = Open(file);
                var preamble = await BackupPreamble.ReadAsync(stream, cancellationToken);
                if (await BackupFrames.AreWholeAsync(stream, cancellationToken))
                {
                    backups.Add(new StoredBackup(file, preamble.Header, stream.Length));
                }
                else
                {
                    // Cut off, or copied here only in part. It must not stand in for a whole one.
                    unreadable.Add(file);
                }
            }
            catch (BackupException)
            {
                // Somebody changed or put a file here that is no backup. It must not stop new ones from being
                // made; the caller logs how many there are, and the sweep deletes it when it is old.
                unreadable.Add(file);
            }
            catch (FileNotFoundException)
            {
                // Another instance has just deleted it, as too old or for a newer one.
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                // In use, or not for this app to read. One file must not stop the backups or the sweep; the
                // caller tells of it, and it is tried again at the next look.
                unopened.Add(new UnopenedFile(file, error.GetType().Name));
            }
        }

        List<StoredBackup> present = [.. backups.Where(backup => backup.Header.CreatedAt <= now + ClockDifference)];
        return new BackupListing(
            [.. present.OrderByDescending(backup => backup.Header.CreatedAt)], unreadable, unopened, backups.Count - present.Count);
    }

    public string NewPartialPath() => Path.Combine(path, $"{Guid.NewGuid():N}{PartialEnding}");

    public Stream Create(string partial) => create is null ? CreateFile(partial) : create(partial);

    /// <summary>For reading, which several can do at once.</summary>
    public static FileStream Open(string file) =>
        new(file, new FileStreamOptions
        {
            Mode = FileMode.Open,
            Access = FileAccess.Read,
            Share = FileShare.Read,
            BufferSize = 0,
            Options = FileOptions.Asynchronous | FileOptions.SequentialScan,
        });

    /// <summary>
    /// Gives a whole and checked backup its real name, in one step. The name has the second in which it was begun. If
    /// that is taken, by one for another key or by a damaged file, a number is added: nothing is ever written over.
    /// </summary>
    public StoredBackup Publish(string partial, BackupHeader header)
    {
        var name = "recipevault-" + header.CreatedAt.UtcDateTime.ToString("yyyyMMdd'T'HHmmss'Z'", CultureInfo.InvariantCulture);
        for (var number = 1; ; number++)
        {
            var final = Path.Combine(path, (number == 1 ? name : string.Create(CultureInfo.InvariantCulture, $"{name}-{number}")) + Ending);
            try
            {
                File.Move(partial, final, overwrite: false);
                return new StoredBackup(final, header, new FileInfo(final).Length);
            }
            catch (IOException) when (File.Exists(final) && File.Exists(partial))
            {
                // The name is taken. That is no failure of the backup, which gets the next one.
            }
        }
    }

    /// <summary>What a run left that was stopped with the app.</summary>
    public IReadOnlyList<string> StalePartials(DateTimeOffset now) =>
        [.. Directory.EnumerateFiles(path, "*" + PartialEnding)
            .Where(partial => IsFromBefore(partial, now - PartialIsStaleAfter))];

    /// <summary>By the file's own date, for one that does not say itself when it was made.</summary>
    public static bool IsFromBefore(string file, DateTimeOffset time)
    {
        try
        {
            return File.GetLastWriteTimeUtc(file) < time.UtcDateTime;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // Its date is not to be had, so it is not known to be old. The other files still go.
            return false;
        }
    }

    public static FileStream CreateFile(string file)
    {
        var options = new FileStreamOptions
        {
            Mode = FileMode.CreateNew,
            Access = FileAccess.Write,
            Share = FileShare.None,
            BufferSize = 0,
            Options = FileOptions.Asynchronous,
        };
        if (!OperatingSystem.IsWindows())
        {
            options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        }

        return new FileStream(file, options);
    }
}
