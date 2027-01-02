using System.Security.Cryptography;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using NpgsqlTypes;
using RecipeVault.Infrastructure.Postgres;
using Xunit;

namespace RecipeVault.PostgresTests;

[CollectionDefinition(Name)]
public sealed class PostgresCollection : ICollectionFixture<PostgresFixture>
{
    public const string Name = "PostgreSQL";
}

/// <summary>
/// A database of its own in the PostgreSQL that <c>RECIPEVAULT_POSTGRES_TESTS</c> names (the connection
/// string of its superuser; scripts/postgres-tests.sh sets it), set up with the app's own scripts. The
/// stores under test sign in as the app's role; <see cref="Admin"/> is for looking and for getting in the way.
/// One run at a time in one server, because the app's role is shared by all of its databases.
/// </summary>
public sealed class PostgresFixture : IAsyncLifetime
{
    public const string ConnectionVariable = "RECIPEVAULT_POSTGRES_TESTS";

    private readonly string _databaseName = $"rv_{Guid.NewGuid():N}";
    private readonly string _password = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));

    public NpgsqlDataSource Admin { get; private set; } = null!;

    internal PostgresOptions Options { get; private set; } = null!;

    internal NpgsqlDataSource Source { get; private set; } = null!;

    /// <summary>The gateway the stores under test share, as in the app but without the daily purge.</summary>
    internal PostgresDatabase Database { get; private set; } = null!;

    public async Task InitializeAsync()
    {
        // As the app does before its first call. Without it, calls that wait on a silent network can hold up each other.
        PostgresThreads.OfThisProcess().Reserve(NullLogger.Instance);
        var server = new NpgsqlConnectionStringBuilder(
            Environment.GetEnvironmentVariable(ConnectionVariable)
            ?? throw new InvalidOperationException($"{ConnectionVariable} is not set. Run scripts/postgres-tests.sh, which starts a PostgreSQL."));
        await using (var source = NpgsqlDataSource.Create(server))
        {
            await using var create = source.CreateCommand($"CREATE DATABASE {_databaseName}");
            await create.ExecuteNonQueryAsync();
        }

        Admin = NpgsqlDataSource.Create(new NpgsqlConnectionStringBuilder(server.ConnectionString) { Database = _databaseName });
        await RunSetUpAsync();
        await AdminAsync($"ALTER ROLE {PostgresSchema.AppRoleName} LOGIN PASSWORD '{_password}' CONNECTION LIMIT -1");
        Options = new PostgresOptions
        {
            ConnectionString = new NpgsqlConnectionStringBuilder
            {
                Host = server.Host,
                Port = server.Port,
                Database = _databaseName,
                Username = PostgresSchema.AppRoleName,
                Password = _password,
            }.ConnectionString,
        };
        Source = PostgresConnections.Create(Options);
        Database = new PostgresDatabase(Source, TimeProvider.System);
    }

    public async Task DisposeAsync()
    {
        await Source.DisposeAsync();
        await Admin.DisposeAsync();
    }

    public async Task RunSetUpAsync()
    {
        await AdminAsync(PostgresSchema.Tables);
        await AdminAsync(PostgresSchema.AppRole);
    }

    /// <summary>Runs SQL as the superuser. <paramref name="values"/> are $1, $2 and so on.</summary>
    public async Task<int> AdminAsync(string sql, params object[] values)
    {
        await using var command = AdminCommand(sql, values);
        return await command.ExecuteNonQueryAsync();
    }

    /// <summary>The one value the SQL gives; an error when it gives none.</summary>
    public async Task<T> AdminValueAsync<T>(string sql, params object[] values)
    {
        await using var command = AdminCommand(sql, values);
        return (T)(await command.ExecuteScalarAsync())!;
    }

    /// <summary>Puts a document into the table as it stands, past the stores, at a version of its own.</summary>
    public async Task PutAsync(string partition, string id, string docType, JsonObject body, string sortKey = "", DateTimeOffset? expiresAt = null)
    {
        await using var command = AdminCommand(
            """
            INSERT INTO recipevault.documents (partition, id, doc_type, body, sort_key, version, updated_at, expires_at)
            VALUES ($1, $2, $3, $4, $5, $6, now(), $7)
            ON CONFLICT (partition, id) DO UPDATE SET
                body = excluded.body, sort_key = excluded.sort_key, version = excluded.version, expires_at = excluded.expires_at
            """,
            [partition, id, docType, body.ToJsonString(), sortKey, $"\"{Guid.NewGuid():N}\""]);
        command.Parameters.Add(new NpgsqlParameter
        {
            NpgsqlDbType = NpgsqlDbType.TimestampTz, Value = (object?)expiresAt?.ToUniversalTime() ?? DBNull.Value,
        });
        await command.ExecuteNonQueryAsync();
    }

    /// <summary>The body exactly as stored.</summary>
    public async Task<JsonObject> StoredAsync(string partition, string id) =>
        JsonNode.Parse(await AdminValueAsync<string>("SELECT body FROM recipevault.documents WHERE partition = $1 AND id = $2", partition, id))!.AsObject();

    /// <summary>Everything stored for one partition, every column, to compare before and after.</summary>
    public Task<string> EverythingOfAsync(string partition) =>
        AdminValueAsync<string>(
            "SELECT coalesce(string_agg(d::text, chr(10) ORDER BY id), '') FROM recipevault.documents d WHERE partition = $1", partition);

    public async Task<int> RowsOfAsync(string partition) =>
        (int)await AdminValueAsync<long>("SELECT count(*) FROM recipevault.documents WHERE partition = $1", partition);

    /// <summary>Returns once <paramref name="count"/> calls of the app's role stand waiting for a lock.</summary>
    public async Task UntilBlockedAsync(int count = 1)
    {
        for (var attempt = 0; attempt < 500; attempt++)
        {
            if (await AdminValueAsync<long>(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = $1 AND usename = $2 AND wait_event_type = 'Lock'",
                _databaseName, PostgresSchema.AppRoleName) >= count)
            {
                return;
            }

            await Task.Delay(20);
        }

        Assert.Fail($"Not {count} calls of the app were waiting for a lock within 10 seconds.");
    }

    /// <summary>Ends the app's connections and waits until they are gone, as a restart of the database does.</summary>
    public Task EndConnectionsAsync() =>
        AdminAsync(
            "SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity WHERE datname = $1 AND usename = $2",
            _databaseName, PostgresSchema.AppRoleName);

    private NpgsqlCommand AdminCommand(string sql, object[] values)
    {
        var command = Admin.CreateCommand(sql);
        foreach (var value in values)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = value });
        }

        return command;
    }
}
