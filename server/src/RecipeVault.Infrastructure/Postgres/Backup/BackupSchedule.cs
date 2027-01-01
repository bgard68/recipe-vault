namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>When the next backup is due. Days are UTC.</summary>
internal static class BackupSchedule
{
    /// <summary>How long before its greatest age the newest is followed by another, which leaves time for three tries.</summary>
    private const int RenewDaysEarly = 3;

    private static readonly TimeSpan Week = TimeSpan.FromDays(7);

    /// <summary>
    /// Once a day, or once a week when the newest holds more than <paramref name="weeklyAboveBytes"/>. At once
    /// when there is none for the present key, because the others are of no use to whoever has the new one.
    /// </summary>
    public static bool IsDue(BackupHeader? newest, string keyId, DateTimeOffset now, long weeklyAboveBytes)
    {
        if (newest is null || newest.KeyId != keyId)
        {
            return true;
        }

        var age = now - newest.CreatedAt;

        // A clock a little ahead can have made one tomorrow already; later ones are not listed (BackupListing).
        return newest.CreatedAt.UtcDateTime.Date != now.UtcDateTime.Date
            && (newest.Bytes <= weeklyAboveBytes || age < TimeSpan.Zero || age >= Week);
    }

    /// <summary>
    /// True when <paramref name="newest"/> is nearly too old. Then a new one is made even if nothing has changed,
    /// so that this does not come up again the next day, and the old one can go.
    /// </summary>
    public static bool HasToBeRenewed(BackupHeader newest, DateTimeOffset now, int maxAgeDays) =>
        newest.CreatedAt < now.AddDays(RenewDaysEarly - maxAgeDays);

    public static DateTimeOffset NextDay(DateTimeOffset now) => new(now.UtcDateTime.Date.AddDays(1), TimeSpan.Zero);
}
