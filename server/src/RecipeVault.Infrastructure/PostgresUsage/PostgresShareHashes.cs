using Microsoft.Extensions.Logging;
using Npgsql;
using NpgsqlTypes;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.PostgresUsage;

/// <summary>
/// Reads the hashes of all links, for <see cref="KnownShareLinks"/>. Of the partitions, it can only name those
/// of the links; whose recipe one is for stays in the database.
/// </summary>
public sealed class PostgresShareHashes
{
    /// <summary>About 2 MB in memory. A link is made by hand, so this is far more than are expected.</summary>
    public const int MaxLinks = 20_000;

    /// <summary>A range and not LIKE, so that the key's own index is used. ';' comes right after ':'.</summary>
    private const string Sql =
        $"""
        SELECT partition FROM recipevault.documents
        WHERE partition >= 'share:' AND partition < 'share;' AND id = @id AND (expires_at IS NULL OR expires_at > @now)
        LIMIT @limit
        """;

    private readonly NpgsqlDataSource _source;
    private readonly TimeProvider _clock;
    private readonly ILogger _logger;

    internal PostgresShareHashes(NpgsqlDataSource source, TimeProvider clock, ILogger<PostgresShareHashes> logger)
    {
        _source = source;
        _clock = clock;
        _logger = logger;
    }

    /// <summary>Null when there are more than <see cref="MaxLinks"/>.</summary>
    /// <exception cref="Application.Recipes.RecipeStoreException">The database does not answer.</exception>
    public async Task<IReadOnlyCollection<string>?> ReadAsync(CancellationToken cancellationToken)
    {
        var hashes = await PostgresFailures.TranslateAsync(
            () => PostgresCallLimit.RunAsync(ReadOnceAsync, _clock, cancellationToken));
        if (hashes.Count <= MaxLinks)
        {
            return hashes;
        }

        _logger.LogWarning(
            "There are more than {MaxLinks} shared links, too many to keep in memory, so each made-up link now costs a read", MaxLinks);
        return null;
    }

    private async Task<List<string>> ReadOnceAsync(CancellationToken cancellationToken)
    {
        await using var connection = await _source.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand(Sql, connection);
        command.Parameters.AddWithValue("id", NpgsqlDbType.Text, ShareIds.LookupId);
        command.Parameters.AddWithValue("now", NpgsqlDbType.TimestampTz, _clock.GetUtcNow().ToUniversalTime());
        command.Parameters.AddWithValue("limit", NpgsqlDbType.Integer, MaxLinks + 1);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var hashes = new List<string>();
        while (await reader.ReadAsync(cancellationToken))
        {
            hashes.Add(reader.GetString(0)[ShareLookup.PartitionPrefix.Length..]);
        }

        return hashes;
    }
}
