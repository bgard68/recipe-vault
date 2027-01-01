using Npgsql;
using RecipeVault.Infrastructure.Postgres;

namespace RecipeVault.Infrastructure.PostgresUsage;

/// <summary>How many bytes the database takes, by its own count. The app's role may ask that.</summary>
public sealed class PostgresDatabaseSize
{
    private const string Sql = "SELECT pg_database_size(current_database())";

    private readonly NpgsqlDataSource _source;
    private readonly TimeProvider _clock;

    internal PostgresDatabaseSize(NpgsqlDataSource source, TimeProvider clock)
    {
        _source = source;
        _clock = clock;
    }

    /// <exception cref="Application.Recipes.RecipeStoreException">The database does not answer.</exception>
    public Task<long> ReadAsync(CancellationToken cancellationToken) =>
        PostgresFailures.TranslateAsync(() => PostgresCallLimit.RunAsync(ReadOnceAsync, _clock, cancellationToken));

    private async Task<long> ReadOnceAsync(CancellationToken cancellationToken)
    {
        await using var connection = await _source.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand(Sql, connection);
        return (long)(await command.ExecuteScalarAsync(cancellationToken))!;
    }
}
