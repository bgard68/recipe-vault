using System.Runtime.CompilerServices;
using Npgsql;
using NpgsqlTypes;
using RecipeVault.Infrastructure.Postgres;

namespace RecipeVault.DataCopy.PostgreSql;

/// <summary>
/// The app's table in PostgreSQL, as a source or a target. Needs no more rights than the app's own role has.
/// Reads a page at a time by id and not one long result, because that role's statements may take 60 seconds.
/// </summary>
internal sealed class PostgresDocuments(NpgsqlDataSource source, TimeProvider clock) : IDocumentTarget
{
    /// <summary>Documents in one page. Few, because some are pictures.</summary>
    public const int PageSize = 20;

    private const string TableExists = "SELECT to_regclass('recipevault.documents') IS NOT NULL";

    private const string Partitions = "SELECT partition, count(*) FROM recipevault.documents GROUP BY partition";

    /// <summary>The ids are in the order of their bytes (COLLATE "C" in schema.sql), and none is empty.</summary>
    private const string Page =
        $"SELECT {PostgresForm.Columns} FROM recipevault.documents WHERE partition = @partition AND id > @after ORDER BY id LIMIT @limit";

    private readonly PostgresCalls _calls = new(source, clock);

    public string Name => "PostgreSQL";

    public bool KeepsVersions => true;

    public TimeSpan ExpirySlack => TimeSpan.Zero;

    public async Task CheckAsync(CancellationToken cancellationToken)
    {
        var (exists, _) = await _calls.RunAsync(
            async connection =>
            {
                await using var command = new NpgsqlCommand(TableExists, connection);
                return (bool)(await command.ExecuteScalarAsync(cancellationToken))!;
            },
            cancellationToken);
        if (!exists)
        {
            throw new CopyException("PostgreSQL does not have the app's table. Run schema.sql and app-role.sql first.");
        }
    }

    public async Task<IReadOnlyDictionary<string, long>> ListPartitionsAsync(CancellationToken cancellationToken)
    {
        var (partitions, _) = await _calls.RunAsync(
            async connection =>
            {
                var found = new Dictionary<string, long>(StringComparer.Ordinal);
                await using var command = new NpgsqlCommand(Partitions, connection);
                await using var rows = await command.ExecuteReaderAsync(cancellationToken);
                while (await rows.ReadAsync(cancellationToken))
                {
                    found.Add(rows.GetString(0), rows.GetInt64(1));
                }

                return found;
            },
            cancellationToken);
        return partitions;
    }

    public async IAsyncEnumerable<CopyDocument> ReadAsync(string partition, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        var after = "";
        List<CopyDocument> page;
        do
        {
            var from = after;
            (page, _) = await _calls.RunAsync(connection => PageAsync(connection, partition, from, cancellationToken), cancellationToken);
            foreach (var document in page)
            {
                after = document.Id;
                yield return document;
            }
        }
        while (page.Count == PageSize);
    }

    /// <summary>The text of the body needs no check: JSON has both of these only as an escape.</summary>
    public string? WhyNot(CopyDocument document) =>
        document.Id.Length > 0
        && PostgresText.CanStore(document.Id)
        && PostgresText.CanStore(document.Partition)
        && PostgresText.CanStore(document.Version)
        && PostgresText.CanStore(PostgresForm.SortKeyOf(document))
            ? null
            : "has an id or a date PostgreSQL does not take";

    /// <summary>Through the app's own writer, one statement and so one transaction for each.</summary>
    public async Task InsertAsync(CopyDocument document, CancellationToken cancellationToken)
    {
        var row = PostgresForm.Write(document);
        var (stored, mayBeDone) = await _calls.RunAsync(
            connection => new DocumentWriter(connection, document.Partition, clock).InsertAsync(row, cancellationToken), cancellationToken);

        // After an attempt whose answer was lost, the document in the way is this one. The comparison proves it.
        if (!stored && !mayBeDone)
        {
            throw new CopyException($"A document ({document.Kind.Name}) appeared in PostgreSQL during the copy. Something else writes to it.");
        }
    }

    private static async Task<List<CopyDocument>> PageAsync(
        NpgsqlConnection connection, string partition, string after, CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand(Page, connection);
        command.Parameters.AddWithValue("partition", NpgsqlDbType.Text, partition);
        command.Parameters.AddWithValue("after", NpgsqlDbType.Text, after);
        command.Parameters.AddWithValue("limit", NpgsqlDbType.Integer, PageSize);
        await using var rows = await command.ExecuteReaderAsync(cancellationToken);
        var page = new List<CopyDocument>();
        while (await rows.ReadAsync(cancellationToken))
        {
            page.Add(PostgresForm.Read(partition, rows));
        }

        return page;
    }
}
