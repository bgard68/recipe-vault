using System.Globalization;
using RecipeVault.Infrastructure.Postgres.Backup;

namespace RecipeVault.Restore;

/// <summary>
/// Deletes the copies of backups on the owner's PC that are too old, because what users deleted is still in
/// them. Goes by what a file says of itself, not by its name or date, and needs no key for that. The newest stays
/// whatever its age, and so does every file that is no backup.
/// </summary>
/// <param name="answer">Asks a question that is not secret. Null when there is nobody to answer.</param>
internal sealed class FolderTidy(TextWriter messages, Func<string, string?> answer, TimeProvider clock)
{
    public const int MaxDays = 3650;

    /// <param name="days">How old a backup may be; null for as old as the app lets its own get.</param>
    public async Task RunAsync(string folder, string? days, CancellationToken cancellationToken)
    {
        var limit = Limit(days);
        var path = Path.GetFullPath(folder);
        var now = clock.GetUtcNow();
        var listing = await new BackupFolder(path, path).ListAsync(now, cancellationToken);
        if (listing.Unreadable.Count > 0)
        {
            await messages.WriteLineAsync(
                $"Left alone: {listing.Unreadable.Count} files that are named like a backup but are none, or are damaged or cut off. Look at them yourself: a damaged one can still hold data.");
        }

        foreach (var unopened in listing.Unopened)
        {
            await messages.WriteLineAsync($"Left alone, because it could not be opened ({unopened.Cause}): {ConsoleText.NameOf(unopened.Path)}");
        }

        if (listing.FromLater > 0)
        {
            await messages.WriteLineAsync($"Left alone: {listing.FromLater} backups that say they were made later than now.");
        }

        var tooOld = BackupRetention.TooOld(listing.Backups, now.AddDays(-limit));
        if (tooOld.Count == 0)
        {
            await messages.WriteLineAsync($"Nothing to delete: besides the newest, no backup here is older than {limit} days.");
            return;
        }

        await messages.WriteLineAsync($"Older than {limit} days, to be deleted for good:");
        foreach (var backup in tooOld)
        {
            await messages.WriteLineAsync("  " + Describe(backup));
        }

        // A whole one, or it would not be in the list (BackupFrames), so what is deleted has something to stand in for it.
        await messages.WriteLineAsync(
            "The newest, which stays:\n  " + Describe(listing.Newest!)
            + "\nIt is complete. Whether every byte in it is right can only be told with the key: run check on it first.");
        if (!ConsoleText.IsYes(answer($"Delete these {tooOld.Count}? Type yes:")))
        {
            throw new ToolException("The answer was not yes. Nothing was deleted.");
        }

        await DeleteAsync(tooOld, cancellationToken);
    }

    private async Task DeleteAsync(IReadOnlyList<StoredBackup> backups, CancellationToken cancellationToken)
    {
        var deleted = 0;
        foreach (var backup in backups)
        {
            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                File.Delete(backup.Path);
                deleted++;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                // In use or write-protected. It must not keep the others, and the count below tells of it.
                await messages.WriteLineAsync($"Not deleted ({error.GetType().Name}): {ConsoleText.NameOf(backup.Path)}");
            }
        }

        if (deleted < backups.Count)
        {
            throw new ToolException($"{deleted} deleted, {backups.Count - deleted} could not be.");
        }

        await messages.WriteLineAsync($"{deleted} deleted.");
    }

    private static int Limit(string? days)
    {
        if (days is null)
        {
            return new BackupOptions().MaxAgeDays;
        }

        return int.TryParse(days, NumberStyles.None, CultureInfo.InvariantCulture, out var limit) && limit is >= 1 and <= MaxDays
            ? limit
            : throw new ToolException($"The days have to be a whole number from 1 to {MaxDays}. Nothing was deleted.");
    }

    private static string Describe(StoredBackup backup) => string.Create(
        CultureInfo.InvariantCulture,
        $"{backup.Header.CreatedAt.UtcDateTime:yyyy-MM-dd HH:mm} UTC, {backup.Header.Documents} documents, {ConsoleText.NameOf(backup.Path)}");
}
