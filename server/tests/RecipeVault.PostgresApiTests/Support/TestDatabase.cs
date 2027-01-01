using System.Security.Cryptography;
using Npgsql;
using RecipeVault.Infrastructure.Postgres;
using Xunit;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// A database of its own in the PostgreSQL that <c>RECIPEVAULT_POSTGRES_TESTS</c> names (the connection
/// string of its superuser; scripts/postgres-tests.sh sets it), set up with the app's own two scripts. The app
/// signs in as its own role; the methods here are the superuser's, for looking and for getting in the way.
/// Dropped when disposed. One run at a time in one server, because the role is shared by all its databases.
/// </summary>
internal sealed class TestDatabase : IAsyncDisposable
{
    private const string ConnectionVariable = "RECIPEVAULT_POSTGRES_TESTS";
    private const string AppRole = "recipevault_app";

    /// <summary>One set-up at a time: two that change the one role at once fail ("tuple concurrently updated").</summary>
    private static readonly SemaphoreSlim SettingUp = new(1, 1);

    private readonly NpgsqlDataSource _server;
    private readonly NpgsqlDataSource _admin;

    private TestDatabase(string name, NpgsqlDataSource server, NpgsqlDataSource admin, NpgsqlConnectionStringBuilder app)
    {
        (Name, _server, _admin, App) = (name, server, admin, app);
    }

    /// <summary>The app role's password in this run.</summary>
    public static string Password { get; } = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));

    public string Name { get; }

    /// <summary>What the app connects with.</summary>
    public NpgsqlConnectionStringBuilder App { get; }

    /// <param name="tablespace">Where its tables are; null for the usual place.</param>
    public static async Task<TestDatabase> CreateAsync(string? tablespace = null)
    {
        var settings = new NpgsqlConnectionStringBuilder(
            Environment.GetEnvironmentVariable(ConnectionVariable)
            ?? throw new InvalidOperationException($"{ConnectionVariable} is not set. Run scripts/postgres-tests.sh, which starts a PostgreSQL."));
        var name = $"rv_{Guid.NewGuid():N}";
        var server = NpgsqlDataSource.Create(settings);
        await using (var create = server.CreateCommand($"CREATE DATABASE {name}{(tablespace is null ? "" : $" TABLESPACE {tablespace}")}"))
        {
            await create.ExecuteNonQueryAsync();
        }

        var database = new TestDatabase(
            name,
            server,
            NpgsqlDataSource.Create(new NpgsqlConnectionStringBuilder(settings.ConnectionString) { Database = name }),
            new NpgsqlConnectionStringBuilder
            {
                Host = settings.Host,
                Port = settings.Port,
                Database = name,
                Username = AppRole,
                Password = Password,
            });
        await SettingUp.WaitAsync();
        try
        {
            await database.RunAsync(Script("schema.sql"));
            await database.RunAsync(Script("app-role.sql"));
            await database.RunAsync($"ALTER ROLE {AppRole} LOGIN PASSWORD '{Password}'");
        }
        finally
        {
            SettingUp.Release();
        }

        return database;
    }

    public async ValueTask DisposeAsync()
    {
        await _admin.DisposeAsync();
        await using (var drop = _server.CreateCommand($"DROP DATABASE {Name} WITH (FORCE)"))
        {
            await drop.ExecuteNonQueryAsync();
        }

        await _server.DisposeAsync();
    }

    /// <summary>Runs SQL. <paramref name="values"/> are $1, $2 and so on.</summary>
    public async Task<int> RunAsync(string sql, params object[] values)
    {
        await using var command = Command(sql, values);
        return await command.ExecuteNonQueryAsync();
    }

    /// <summary>The one value the SQL gives; an error when it gives none.</summary>
    public async Task<T> ValueAsync<T>(string sql, params object[] values)
    {
        await using var command = Command(sql, values);
        return (T)(await command.ExecuteScalarAsync())!;
    }

    /// <summary>The first two columns of every row.</summary>
    public async Task<List<(string First, string Second)>> PairsAsync(string sql, params object[] values)
    {
        await using var command = Command(sql, values);
        await using var reader = await command.ExecuteReaderAsync();
        var pairs = new List<(string, string)>();
        while (await reader.ReadAsync())
        {
            pairs.Add((reader.GetString(0), reader.GetString(1)));
        }

        return pairs;
    }

    /// <summary>Every column of every row that is not in <paramref name="partition"/>, to compare before and after.</summary>
    public Task<string> EverythingButAsync(string partition) =>
        ValueAsync<string>(
            "SELECT coalesce(string_agg(d::text, chr(10) ORDER BY partition, id), '') FROM recipevault.documents d WHERE partition <> $1",
            partition);

    public Task<long> CountAsync(string partition) =>
        ValueAsync<long>("SELECT count(*) FROM recipevault.documents WHERE partition = $1", partition);

    /// <summary>Settings of the database, which every later connection of the app gets; those it has are ended.</summary>
    public async Task SetAsync(string setting)
    {
        await RunAsync($"ALTER DATABASE {Name} SET {setting}");
        await EndConnectionsAsync();
    }

    public async Task ResetAsync()
    {
        await RunAsync($"ALTER DATABASE {Name} RESET ALL");
        await EndConnectionsAsync();
    }

    /// <summary>Ends the app's connections and waits until they are gone, as a restart of the database does.</summary>
    public Task EndConnectionsAsync() =>
        RunAsync("SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity WHERE datname = $1 AND usename = $2", Name, AppRole);

    /// <summary>Returns once <paramref name="count"/> calls of the app stand waiting for a lock.</summary>
    public async Task UntilBlockedAsync(int count)
    {
        for (var attempt = 0; attempt < 500; attempt++)
        {
            if (await ValueAsync<long>(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = $1 AND usename = $2 AND wait_event_type = 'Lock'", Name, AppRole) >= count)
            {
                return;
            }

            await Task.Delay(20);
        }

        Assert.Fail($"Not {count} calls of the app were waiting for a lock within 10 seconds.");
    }

    /// <summary>
    /// Until this is disposed nobody can write or lock a row, and everybody can read. So requests that are
    /// sent meanwhile are all under way, past their first reads, when it ends.
    /// </summary>
    public Task<IAsyncDisposable> HoldWritesAsync() => HoldAsync("EXCLUSIVE");

    /// <summary>Until this is disposed nobody can read or write, so a request waits at the first thing that it asks.</summary>
    public Task<IAsyncDisposable> HoldReadsAndWritesAsync() => HoldAsync("ACCESS EXCLUSIVE");

    private async Task<IAsyncDisposable> HoldAsync(string mode)
    {
        var connection = await _admin.OpenConnectionAsync();
        await using var command = new NpgsqlCommand($"BEGIN; LOCK TABLE recipevault.documents IN {mode} MODE", connection);
        await command.ExecuteNonQueryAsync();
        return new Hold(connection);
    }

    private static string Script(string name)
    {
        using var stream = typeof(PostgresOptions).Assembly.GetManifestResourceStream($"RecipeVault.Infrastructure.Postgres.Sql.{name}")
            ?? throw new InvalidOperationException($"The script {name} is missing from the app.");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    private NpgsqlCommand Command(string sql, object[] values)
    {
        var command = _admin.CreateCommand(sql);
        foreach (var value in values)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = value });
        }

        return command;
    }

    private sealed class Hold(NpgsqlConnection connection) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync()
        {
            await using (var end = new NpgsqlCommand("ROLLBACK", connection))
            {
                await end.ExecuteNonQueryAsync();
            }

            await connection.DisposeAsync();
        }
    }
}
