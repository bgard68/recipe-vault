using Microsoft.Extensions.Logging;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Deletes files in the backup folder. One that cannot be deleted, because somebody is reading it for example,
/// keeps neither the others nor a new backup from their way.
/// </summary>
internal sealed class BackupRemoval(ILogger logger)
{
    /// <summary>Returns those that are still there. The next sweep or run tries them again.</summary>
    public IReadOnlySet<string> Delete(IEnumerable<string> files)
    {
        var left = new HashSet<string>(StringComparer.Ordinal);
        foreach (var file in files)
        {
            try
            {
                File.Delete(file);
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                // Told, and given back to the caller. No name or text: they hold a path.
                left.Add(file);
                logger.LogError("A file in the backup folder could not be deleted ({Cause})", error.GetType().Name);
            }
        }

        return left;
    }
}
