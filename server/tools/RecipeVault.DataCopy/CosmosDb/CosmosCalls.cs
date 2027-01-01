using System.Net;

namespace RecipeVault.DataCopy.CosmosDb;

/// <summary>
/// Makes the calls one after the other, at a pace under the database's 400 request units a second, and makes
/// a call again that was refused for now. A call starts only once what all before it cost is spread out at
/// <see cref="ChargePerSecond"/>; what one costs is known only afterwards, so a dear one is paid for by the wait after it.
/// </summary>
internal sealed class CosmosCalls(TimeProvider clock)
{
    /// <summary>Three quarters of what the database has, which leaves some for the app.</summary>
    public const double ChargePerSecond = 300;

    /// <summary>For 429, which passes.</summary>
    public const int MaxThrottledAttempts = 30;

    /// <summary>For the failures after which nobody knows whether the call was done.</summary>
    public const int MaxUnavailableAttempts = 6;

    private static readonly TimeSpan LongestWait = TimeSpan.FromSeconds(30);

    private readonly long _start = clock.GetTimestamp();

    /// <summary>When the next call may start, counted from <see cref="_start"/>.</summary>
    private TimeSpan _free = TimeSpan.Zero;

    /// <summary>
    /// The answer, and whether an earlier attempt may have been done without its answer arriving. Any status
    /// but "try later" is an answer. <paramref name="call"/> is run anew for each attempt.
    /// </summary>
    public async Task<(CosmosReply Reply, bool MayBeDone)> RunAsync(Func<Task<CosmosReply>> call, CancellationToken cancellationToken)
    {
        var throttled = 0;
        var unavailable = 0;
        while (true)
        {
            var reply = await PacedAsync(call, cancellationToken);
            if (reply.Status == HttpStatusCode.TooManyRequests)
            {
                if (++throttled == MaxThrottledAttempts)
                {
                    throw new CopyException($"Cosmos DB was too busy {MaxThrottledAttempts} times in a row. Try again later.");
                }

                await WaitAsync(throttled, reply.RetryAfter, cancellationToken);
            }
            else if (IsUnavailable(reply.Status))
            {
                if (++unavailable == MaxUnavailableAttempts)
                {
                    throw new CopyException($"Cosmos DB could not be reached ({(int)reply.Status}), {MaxUnavailableAttempts} times.");
                }

                await WaitAsync(unavailable, reply.RetryAfter, cancellationToken);
            }
            else
            {
                return (reply, unavailable > 0);
            }
        }
    }

    private async Task<CosmosReply> PacedAsync(Func<Task<CosmosReply>> call, CancellationToken cancellationToken)
    {
        var early = _free - clock.GetElapsedTime(_start);
        if (early > TimeSpan.Zero)
        {
            await Task.Delay(early, clock, cancellationToken);
        }

        cancellationToken.ThrowIfCancellationRequested();
        var started = clock.GetElapsedTime(_start);
        var reply = await call();
        _free = started + TimeSpan.FromSeconds(reply.Charge / ChargePerSecond);
        return reply;
    }

    /// <summary>As long as Cosmos DB says, and at least a little longer each time.</summary>
    private Task WaitAsync(int attempt, TimeSpan? asked, CancellationToken cancellationToken)
    {
        var own = TimeSpan.FromMilliseconds(Math.Min(250 * Math.Pow(2, attempt - 1), LongestWait.TotalMilliseconds));
        return Task.Delay(asked > own ? asked.Value : own, clock, cancellationToken);
    }

    /// <summary>Timeout, gone (the data moved to another machine), "retry with" and unavailable.</summary>
    private static bool IsUnavailable(HttpStatusCode status) =>
        status is HttpStatusCode.RequestTimeout or HttpStatusCode.Gone or (HttpStatusCode)449
            or HttpStatusCode.InternalServerError or HttpStatusCode.ServiceUnavailable;
}
