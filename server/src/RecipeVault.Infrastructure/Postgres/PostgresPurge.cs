using Npgsql;
using NpgsqlTypes;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Deletes what has expired, which PostgreSQL does not do by itself, in every partition. Nothing reads an
/// expired document before that, so it is no matter when this runs; <see cref="PostgresDailyPurge"/> sees to
/// it that it does, and a backup should run it first.
/// </summary>
internal sealed class PostgresPurge(NpgsqlDataSource source, TimeProvider clock)
{
    /// <summary>Documents deleted in one transaction: few, because some of them are pictures.</summary>
    public const int LotSize = 100;

    /// <summary>Skips what somebody is using. That is either being replaced, and lives on, or is there the next time.</summary>
    private const string Sql =
        """
        WITH expired AS MATERIALIZED (
            SELECT partition, id FROM recipevault.documents WHERE expires_at <= @now
            ORDER BY expires_at LIMIT @lot FOR UPDATE SKIP LOCKED)
        DELETE FROM recipevault.documents AS d USING expired AS e WHERE d.partition = e.partition AND d.id = e.id
        """;

    /// <summary>
    /// Deletes at most <paramref name="maxLots"/> lots, each on its own. True when nothing more was found.
    /// </summary>
    public Task<bool> RunAsync(int maxLots, CancellationToken cancellationToken) =>
        PostgresFailures.TranslateAsync(async () =>
        {
            await using var connection = await source.OpenConnectionAsync(cancellationToken);
            for (var lot = 0; lot < maxLots; lot++)
            {
                await using var command = new NpgsqlCommand(Sql, connection);
                command.Parameters.AddWithValue("now", NpgsqlDbType.TimestampTz, clock.GetUtcNow().ToUniversalTime());
                command.Parameters.AddWithValue("lot", NpgsqlDbType.Integer, LotSize);
                if (await command.ExecuteNonQueryAsync(cancellationToken) < LotSize)
                {
                    return true;
                }
            }

            return false;
        });
}
