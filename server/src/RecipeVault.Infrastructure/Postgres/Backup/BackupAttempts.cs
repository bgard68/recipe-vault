using System.Text.Json;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>What the disk tells of the last try to make a backup.</summary>
internal enum LastTry
{
    /// <summary>It went well, or there was none.</summary>
    Fine,

    /// <summary>Begun so short a time ago that it may still be under way, here or in another instance.</summary>
    MayBeRunning,

    Failed,
}

/// <summary>
/// Remembers on the disk that a backup was begun, and forgets it when it is done. So a backup that fails, or
/// that takes the app down with it, is not begun again at every start of the app: each try costs processor
/// time and database traffic, and both are limited.
/// </summary>
internal sealed class BackupAttempts(string folder)
{
    public const string FileName = "attempts.json";

    /// <summary>What is on the disk while one is under way, or after one that failed.</summary>
    internal sealed record Attempts(int InARow, DateTimeOffset LastAt);

    private string File => Path.Combine(folder, FileName);

    /// <summary>When it may be tried again, or null when the last one was not a failure.</summary>
    public async Task<DateTimeOffset?> NextTryAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (await ReadAsync(cancellationToken) is not { } attempts || attempts.LastAt > now)
        {
            return null;
        }

        return attempts.LastAt + Wait(attempts.InARow);
    }

    public async Task<LastTry> LastAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        try
        {
            return await ReadAsync(cancellationToken) is not { } attempts ? LastTry.Fine
                : now - attempts.LastAt > BackupTrigger.MaxTime ? LastTry.Failed
                : LastTry.MayBeRunning;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // Somebody may be writing it. This only asks for the health page and must not end a sweep: nothing
            // is claimed now, and if it lasts, the next run fails with it and says so.
            return LastTry.MayBeRunning;
        }
    }

    /// <summary>
    /// Written before anything else is done. If even this cannot be written, no backup could be. Returns what was
    /// there before, for <see cref="TakeBackAsync"/>.
    /// </summary>
    public async Task<Attempts?> BeginAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        var before = await ReadAsync(cancellationToken);
        await WriteAsync(new Attempts(Math.Min(before?.InARow ?? 0, 1000) + 1, now), cancellationToken);
        return before;
    }

    public void Succeeded() => System.IO.File.Delete(File);

    /// <summary>
    /// For one that was stopped with the app, in good order: that is no failure. One that took the app down with
    /// it never gets here, and stays counted. Not to be stopped, because it is what a stop leads to.
    /// </summary>
    public async Task TakeBackAsync(Attempts? before)
    {
        if (before is null)
        {
            Succeeded();
        }
        else
        {
            await WriteAsync(before, CancellationToken.None);
        }
    }

    private static TimeSpan Wait(int failuresInARow) => failuresInARow switch
    {
        <= 1 => TimeSpan.FromHours(1),
        2 => TimeSpan.FromHours(4),
        _ => TimeSpan.FromHours(24),
    };

    private Task WriteAsync(Attempts attempts, CancellationToken cancellationToken) =>
        System.IO.File.WriteAllBytesAsync(File, JsonSerializer.SerializeToUtf8Bytes(attempts), cancellationToken);

    private async Task<Attempts?> ReadAsync(CancellationToken cancellationToken)
    {
        try
        {
            // Shared with everybody, so that a look for the health page never stops a run from writing or deleting it.
            await using var file = new FileStream(
                File, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, bufferSize: 4096, useAsync: true);
            return await JsonSerializer.DeserializeAsync<Attempts>(file, cancellationToken: cancellationToken);
        }
        catch (FileNotFoundException)
        {
            // The usual case: the last backup went well.
            return null;
        }
        catch (JsonException)
        {
            // The app was stopped while writing it. Counting from the start again costs one try at most.
            return null;
        }
    }
}
