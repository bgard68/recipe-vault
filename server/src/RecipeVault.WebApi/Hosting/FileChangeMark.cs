using RecipeVault.Application.Freshness;

namespace RecipeVault.WebApi.Hosting;

/// <summary>Where the files of the app's marks are; null when there is no lasting disk.</summary>
internal sealed record ChangeMarkFolder(string? Path);

/// <summary>
/// A <see cref="ChangeMark"/> that every process of the app sees: a time in a small file on App Service's
/// lasting disk, which all instances share. Two processes run side by side while a new version takes over, and
/// more would if the plan were ever scaled out.
/// <para>
/// The mark is known only while the disk takes what is written to it. So its first use writes the present time
/// and reads it back, which counts as a change. When a later change cannot be written, the mark is unknown here
/// from then on, the file is removed if that is possible, so that it is unknown or new to the others too, and
/// writing is tried again until it succeeds. Until then a process that can still read an old file, on a disk
/// that this one can neither write to nor remove it from, does not know of the change: that is the one gap, and
/// it lasts as long as what that process may keep in memory. A process that stops before a new attempt succeeds
/// never tells of the change, so the other may rely on what it has for up to 24 hours (links) or 12 hours
/// (public recipes).
/// </para>
/// </summary>
/// <param name="file">The file; null when there is no such disk, and then the last change is never known.</param>
/// <param name="clock">The time.</param>
/// <param name="logger">Where a disk that fails is reported, once.</param>
internal sealed class FileChangeMark(MarkFile? file, TimeProvider clock, ILogger<FileChangeMark> logger) : ChangeMark
{
    /// <summary>The longest one call to the disk may hold up a request. After one that hangs, the next do not wait at all.</summary>
    public static readonly TimeSpan DiskLimit = TimeSpan.FromSeconds(2);

    /// <summary>Before the first new attempt to write. Each later wait is twice as long, up to <see cref="LongestRetry"/>.</summary>
    public static readonly TimeSpan FirstRetry = TimeSpan.FromSeconds(10);

    public static readonly TimeSpan LongestRetry = TimeSpan.FromMinutes(10);

    private readonly DiskCalls _disk = new(DiskLimit);
    private readonly Lock _gate = new();

    /// <summary>The number of the last change, from 1 for the start, and of the last one that the file tells of.</summary>
    private long _changes = 1;
    private long _told;
    private bool _used;
    private bool _retrying;
    private int _reported;

    /// <summary>The app's own folder for such files, or null when the disk is not known.</summary>
    public static string? Folder(IConfiguration configuration)
    {
        // As for the backups: HOME only on Windows, because on Linux a container may point it elsewhere.
        var root = OperatingSystem.IsWindows() ? configuration["HOME"] : "/home";
        return !string.IsNullOrWhiteSpace(root) && Path.IsPathFullyQualified(root)
            ? Path.Combine(root, "data", "recipevault")
            : null;
    }

    public override void Set()
    {
        Interlocked.Increment(ref _changes);
        if (file is not null)
        {
            Volatile.Write(ref _used, true);
            WriteOrRetry(file);
        }
    }

    public override DateTimeOffset? Last()
    {
        if (file is null)
        {
            return null;
        }

        try
        {
            if (Interlocked.Exchange(ref _used, true))
            {
                if (!IsTold)
                {
                    return null;
                }

                if (_disk.Run(file.Read) is { } last)
                {
                    return last;
                }

                // Somebody cleared the disk, or another process removed a mark that it could not change: whether
                // there was a change is not known, so there was one now.
                Interlocked.Increment(ref _changes);
            }

            WriteOrRetry(file);
            return IsTold ? _disk.Run(file.Read) : null;
        }
        catch (Exception error) when (IsOfTheDisk(error))
        {
            // Not hidden: null tells the caller that it cannot rely on what it has in memory.
            Report(error);
            return null;
        }
    }

    /// <summary>Whether the file tells of everything that this process changed.</summary>
    private bool IsTold => Interlocked.Read(ref _told) >= Interlocked.Read(ref _changes);

    private void WriteOrRetry(MarkFile target)
    {
        if (TryWrite(target))
        {
            return;
        }

        lock (_gate)
        {
            if (_retrying)
            {
                return;
            }

            _retrying = true;
        }

        _ = Detached.Run(() => RetryAsync(target));
    }

    /// <summary>A timer, but one of the disk only, never of the database, and only while a change is untold.</summary>
    private async Task RetryAsync(MarkFile target)
    {
        for (var wait = FirstRetry; ; wait = wait * 2 < LongestRetry ? wait * 2 : LongestRetry)
        {
            await Task.Delay(wait, clock);
            if (!IsTold && !TryWrite(target))
            {
                continue;
            }

            lock (_gate)
            {
                // A change that came in between and could not be written has seen that this goes on.
                if (IsTold)
                {
                    _retrying = false;
                    return;
                }
            }
        }
    }

    /// <summary>False when the disk does not take it.</summary>
    private bool TryWrite(MarkFile target)
    {
        var change = Interlocked.Read(ref _changes);
        try
        {
            _disk.Run(() =>
            {
                target.Write(clock.GetUtcNow());
                return true;
            });
            TellUpTo(change);
            return true;
        }
        catch (Exception error) when (IsOfTheDisk(error))
        {
            // Not hidden, and not thrown: the change itself must go on, because a recipe that is taken back must
            // not stay public on account of this file. The mark is unknown here from now on (IsTold).
            Report(error);
            TryRemove(target);
            return false;
        }
    }

    /// <summary>A file that is gone is a change to everybody, which is what could not be written.</summary>
    private void TryRemove(MarkFile target)
    {
        try
        {
            _disk.Run(() =>
            {
                target.Remove();
                return true;
            });
        }
        catch (Exception error) when (IsOfTheDisk(error))
        {
            // The disk that did not take the time does not take this either, which is reported already. Writing
            // is tried again until it succeeds.
        }
    }

    private void TellUpTo(long change)
    {
        long told;
        do
        {
            told = Interlocked.Read(ref _told);
        }
        while (told < change && Interlocked.CompareExchange(ref _told, change, told) != told);
    }

    private static bool IsOfTheDisk(Exception error) => error is IOException or UnauthorizedAccessException or TimeoutException;

    private void Report(Exception error)
    {
        if (Interlocked.Exchange(ref _reported, 1) == 0)
        {
            logger.LogWarning(
                "The file that tells other instances of a change cannot be used ({ErrorType}), so the database is asked more often",
                error.GetType().Name);
        }
    }
}
