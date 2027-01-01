using Npgsql;
using RecipeVault.Infrastructure.Postgres;

namespace RecipeVault.DataCopy.PostgreSql;

/// <summary>
/// Runs short pieces of work, each on a connection of its own from the pool, and again when the database was
/// asleep, busy or gone for a moment, as the app judges that (<see cref="PostgresFailures"/>).
/// </summary>
internal sealed class PostgresCalls(NpgsqlDataSource source, TimeProvider clock)
{
    public const int MaxAttempts = 6;

    /// <summary>The result, and whether an earlier attempt may have been done without its answer arriving.</summary>
    public async Task<(T Result, bool MayBeDone)> RunAsync<T>(Func<NpgsqlConnection, Task<T>> work, CancellationToken cancellationToken)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                await using var connection = await source.OpenConnectionAsync(cancellationToken);
                return (await work(connection), attempt > 1);
            }
            catch (Exception error) when (attempt < MaxAttempts && PostgresFailures.Translate(error) is { CredentialFailed: false })
            {
                // Not swallowed: it runs again, and the last failure reaches the caller. The other idle
                // connections are likely lost with this one.
                source.Clear();
                await Task.Delay(TimeSpan.FromMilliseconds(250 * Math.Pow(2, attempt - 1)), clock, cancellationToken);
            }
        }
    }
}
