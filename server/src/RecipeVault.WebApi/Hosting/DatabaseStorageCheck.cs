using Microsoft.Extensions.Options;
using RecipeVault.Application.Freshness;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Warns in the log, at most once a day, when the database has used much of its storage: once that is full,
/// nothing can be saved. It asks right after the database was used for something else, never on a timer, so it
/// wakes nothing.
/// </summary>
/// <param name="readBytes">Asks the database how much it holds.</param>
/// <param name="clock">The time.</param>
/// <param name="options">How much it may hold.</param>
/// <param name="logger">Where the warning goes.</param>
internal sealed class DatabaseStorageCheck(
    Func<CancellationToken, Task<long>> readBytes,
    TimeProvider clock,
    IOptions<DatabaseUsageOptions> options,
    ILogger<DatabaseStorageCheck> logger) : IAsyncDisposable, IDisposable
{
    /// <summary>After the start, which has enough to do on a small server.</summary>
    public static readonly TimeSpan FirstAfter = TimeSpan.FromMinutes(10);

    public static readonly TimeSpan Every = TimeSpan.FromDays(1);

    /// <summary>After one that failed.</summary>
    public static readonly TimeSpan NextTry = TimeSpan.FromHours(1);

    private readonly CancellationTokenSource _stop = new();
    private long _dueTicks = (clock.GetUtcNow() + FirstAfter).UtcTicks;
    private volatile Task _running = Task.CompletedTask;

    /// <summary>The check under way, or the last one. Never fails.</summary>
    public Task Running => _running;

    /// <summary>Costs nothing when none is due. Never fails and never waits.</summary>
    public void AfterUse()
    {
        var now = clock.GetUtcNow();
        var due = Interlocked.Read(ref _dueTicks);
        if (now.UtcTicks < due || _stop.IsCancellationRequested
            || Interlocked.CompareExchange(ref _dueTicks, (now + NextTry).UtcTicks, due) != due)
        {
            return;
        }

        _running = Detached.Run(CheckAsync);
    }

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        await _running;
    }

    public void Dispose() => _stop.Cancel();

    private async Task CheckAsync()
    {
        try
        {
            var bytes = await readBytes(_stop.Token);
            Interlocked.Exchange(ref _dueTicks, (clock.GetUtcNow() + Every).UtcTicks);
            var limits = options.Value;
            var percent = bytes * 100.0 / (limits.StorageMegabytes * DatabaseUsageOptions.BytesPerMegabyte);
            if (percent >= limits.StorageWarnPercent)
            {
                logger.LogWarning(
                    "The database holds {Megabytes} MB, {Percent}% of the {Limit} MB it may: when it is full, nothing can be saved",
                    bytes / DatabaseUsageOptions.BytesPerMegabyte,
                    (int)percent,
                    limits.StorageMegabytes);
            }
        }
        catch (Exception) when (_stop.IsCancellationRequested)
        {
            // The app is shutting down and took the question with it. The next start asks again.
        }
        catch (Exception error)
        {
            // Everything, because nobody waits for this and an error that got out would be lost. It is tried
            // again in an hour. Types and codes only: what the driver says can name the server and the role.
            logger.LogWarning(
                "The database could not be asked how much it holds ({Error})", DatabaseError.Describe(error));
        }
    }
}
