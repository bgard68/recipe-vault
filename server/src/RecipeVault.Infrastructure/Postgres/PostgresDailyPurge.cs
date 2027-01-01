using Microsoft.Extensions.Logging;
using Npgsql;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Runs <see cref="PostgresPurge"/> after the first call to the database since the app started, and after the
/// first one of each later day (UTC). Not on a timer, which would wake a sleeping database for nothing.
/// </summary>
internal sealed class PostgresDailyPurge(PostgresPurge purge, TimeProvider clock, ILogger<PostgresDailyPurge> logger)
{
    /// <summary>Lots in one run, so the request it runs in is not held up for long. The next run does the rest.</summary>
    public const int MaxLots = 5;

    /// <summary>After a run that failed or did not get to the end.</summary>
    public static readonly TimeSpan NextTry = TimeSpan.FromHours(1);

    /// <summary>The longest it may hold up the request it runs in.</summary>
    private static readonly TimeSpan MaxTime = TimeSpan.FromSeconds(5);

    private long _dueTicks;

    /// <summary>Never fails: the call it follows is done, and its answer must reach the user.</summary>
    public async Task RunIfDueAsync()
    {
        var now = clock.GetUtcNow();
        var due = Interlocked.Read(ref _dueTicks);
        if (now.UtcTicks < due || Interlocked.CompareExchange(ref _dueTicks, (now + NextTry).UtcTicks, due) != due)
        {
            return;
        }

        try
        {
            using var limit = new CancellationTokenSource(MaxTime, clock);
            if (await purge.RunAsync(MaxLots, limit.Token))
            {
                Interlocked.Exchange(ref _dueTicks, new DateTimeOffset(now.UtcDateTime.Date.AddDays(1), TimeSpan.Zero).UtcTicks);
            }
        }
        catch (Exception error) when (error is RecipeStoreException or NpgsqlException or OperationCanceledException)
        {
            // The database is busy or gone, refuses the purge, or took too long. Nothing depends on the purge
            // now, and it is tried again in an hour. The type and code only: an error's text can quote a document.
            logger.LogWarning(
                "Expired documents could not be purged ({Cause}, {SqlState})",
                error.GetType().Name,
                (error as PostgresException ?? error.InnerException as PostgresException)?.SqlState);
        }
    }
}
