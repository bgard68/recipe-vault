namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Which backups go. An old one goes only for newer ones that can stand in for it, which an empty or much
/// smaller one cannot: after recipes were lost, the backups of what is left never push out those of before.
/// Age is the exception, because a promise to the users depends on it: what is too old goes, whatever replaces it.
/// </summary>
internal static class BackupRetention
{
    /// <summary>
    /// False when <paramref name="newer"/> is empty, or has less than half of the documents or of the bytes of
    /// <paramref name="older"/>.
    /// </summary>
    public static bool CanStandInFor(BackupHeader newer, BackupHeader older) =>
        older.Documents == 0
        || (newer.Documents > 0 && newer.Documents >= older.Documents / 2.0 && newer.Bytes >= older.Bytes / 2.0);

    /// <summary>
    /// The backup that the newest one cannot stand in for, or null, as it should be. Of several the youngest, which
    /// stays longest.
    /// </summary>
    public static StoredBackup? NewestFullCopy(IReadOnlyList<StoredBackup> newestFirst) =>
        newestFirst.Skip(1).FirstOrDefault(older => !CanStandInFor(newestFirst[0].Header, older.Header));

    /// <summary>
    /// A day early: the next look is tomorrow, and by then one that is let pass now must not be over the age.
    /// </summary>
    public static DateTimeOffset TooOldBefore(DateTimeOffset now, int maxAgeDays) => now.AddDays(1 - maxAgeDays);

    /// <summary>When <see cref="TooOldBefore"/> gets to it, and the next look deletes it.</summary>
    public static DateTimeOffset GoesForItsAgeAt(BackupHeader backup, int maxAgeDays) =>
        backup.CreatedAt + (backup.CreatedAt - TooOldBefore(backup.CreatedAt, maxAgeDays));

    /// <summary>
    /// All that are too old but the newest, which is the only way back if no newer one could be made. Before it is
    /// too old, a newer one is made whether anybody uses the app or not (<see cref="BackupRenewal"/>).
    /// </summary>
    public static IReadOnlyList<StoredBackup> TooOld(IReadOnlyList<StoredBackup> newestFirst, DateTimeOffset madeBefore) =>
        [.. newestFirst.Skip(1).Where(backup => backup.Header.CreatedAt < madeBefore)];

    public static long TotalBytes(IReadOnlyList<StoredBackup> backups) => backups.Sum(backup => backup.FileBytes);

    /// <summary>
    /// Those to delete, oldest first: each one that <paramref name="keep"/> newer ones can stand in for, and
    /// then, while the rest takes more than <paramref name="maxBytes"/>, each that at least one can. The newest has to
    /// be among them: one in between goes itself before long, and what is lost step by step would be lost for good.
    /// <para>
    /// So the rest can go on taking more than that, until age ends it. Each new backup then still replaces those it can
    /// stand in for, and one more stays only when half has been lost again. All that time the health page says so
    /// (<see cref="BackupReport.Smaller"/>), and when the disk is full, the new one fails and the old ones stay.
    /// </para>
    /// </summary>
    public static IReadOnlyList<StoredBackup> ToDelete(IReadOnlyList<StoredBackup> newestFirst, int keep, long maxBytes)
    {
        var kept = newestFirst.ToList();
        var deleted = new List<StoredBackup>();
        DeleteWhere(keep, () => true);
        DeleteWhere(1, () => TotalBytes(kept) > maxBytes);
        return deleted;

        void DeleteWhere(int standIns, Func<bool> needed)
        {
            for (var i = kept.Count - 1; i > 0 && needed(); i--)
            {
                var old = kept[i];
                if (CanStandInFor(kept[0].Header, old.Header)
                    && kept.Take(i).Count(newer => CanStandInFor(newer.Header, old.Header)) >= standIns)
                {
                    kept.RemoveAt(i);
                    deleted.Add(old);
                }
            }
        }
    }
}
