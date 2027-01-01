using Microsoft.Extensions.Logging;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Keeps threads free for requests while PostgreSQL does not answer. A command that gives up asks the server on
/// another connection to cancel, and the driver blocks a thread of the pool for that, on a silent network for as long as
/// connecting may take (<see cref="PostgresConnections.ConnectTimeoutSeconds"/>). The pool starts with one thread
/// per processor and adds more only slowly, so a few such commands would hold up every request, those that need no
/// database included.
/// <para>The setting is the whole process's, so how it is read and made is passed in, and a test need not change it.</para>
/// </summary>
internal sealed class PostgresThreads(Func<(int Workers, int Io)> minimum, Func<int, int, bool> setMinimum)
{
    /// <summary>
    /// At most <see cref="PostgresConnections.MaxPoolSize"/> connections can block a thread each, and the rest stay
    /// free for requests. They are threads that the pool may start at once, not ones that are kept waiting.
    /// </summary>
    public const int MinWorkers = 32;

    public static PostgresThreads OfThisProcess() => new(
        static () =>
        {
            ThreadPool.GetMinThreads(out var workers, out var io);
            return (workers, io);
        },
        ThreadPool.SetMinThreads);

    /// <summary>To be called before the first call to the database. Never lowers the minimum.</summary>
    public void Reserve(ILogger logger)
    {
        var (workers, io) = minimum();
        if (!setMinimum(Math.Max(MinWorkers, workers), io))
        {
            logger.LogWarning(
                "The thread pool refused a minimum of {Workers} threads: while PostgreSQL does not answer, other requests may have to wait",
                MinWorkers);
        }
    }
}
