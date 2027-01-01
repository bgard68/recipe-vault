using System.Security.Cryptography;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using RecipeVault.DataCopy.PostgreSql;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Postgres;
using Xunit;

namespace RecipeVault.DataCopyTests;

/// <summary>All tests that use the server are in this collection: the app's role is shared by all of its databases.</summary>
[CollectionDefinition(Name)]
public sealed class PostgresCollection
{
    public const string Name = "PostgreSQL";
}

/// <summary>
/// An empty database, set up with the app's own scripts, in the PostgreSQL that <c>RECIPEVAULT_POSTGRES_TESTS</c>
/// names. The tool signs in as the app's role, so it is shown to need no more rights than that.
/// </summary>
internal sealed class TestDatabase : IAsyncDisposable
{
    private const string ConnectionVariable = "RECIPEVAULT_POSTGRES_TESTS";

    private readonly NpgsqlDataSource _source;
    private readonly ServiceProvider _stores;
    private readonly string _name;

    private TestDatabase(string name, NpgsqlDataSource admin, string connection, TimeProvider clock)
    {
        _name = name;
        Admin = admin;
        _source = PostgresConnections.Create(new PostgresOptions { ConnectionString = connection });
        Documents = new PostgresDocuments(_source, clock);
        var settings = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Database:Provider"] = "Postgres",
            ["Postgres:ConnectionString"] = connection,
        }).Build();
        _stores = new ServiceCollection()
            .AddSingleton<IConfiguration>(settings)
            .AddSingleton<TimeProvider>(new TimeOnly(clock))
            .AddInfrastructure("not-used.json")
            .BuildServiceProvider();
    }

    /// <summary>The superuser, for looking and for doing damage.</summary>
    public NpgsqlDataSource Admin { get; }

    /// <summary>What is tested.</summary>
    public PostgresDocuments Documents { get; }

    /// <summary>One of the app's own stores over this database, made as the app makes it.</summary>
    public T Store<T>()
        where T : class => _stores.GetRequiredService<T>();

    public static async Task<TestDatabase> CreateAsync(TimeProvider clock, bool withTable = true)
    {
        var server = new NpgsqlConnectionStringBuilder(
            Environment.GetEnvironmentVariable(ConnectionVariable)
            ?? throw new InvalidOperationException($"{ConnectionVariable} is not set. These tests need a PostgreSQL of their own."));
        var name = $"rv_copy_{Guid.NewGuid():N}";
        await using (var source = NpgsqlDataSource.Create(server))
        {
            await using var create = source.CreateCommand($"CREATE DATABASE {name}");
            await create.ExecuteNonQueryAsync();
        }

        var admin = NpgsqlDataSource.Create(new NpgsqlConnectionStringBuilder(server.ConnectionString) { Database = name, MaxPoolSize = 3 });
        var password = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
        await RunAsync(admin, PostgresSchema.Tables);
        await RunAsync(admin, PostgresSchema.AppRole);

        // One password for all databases of a run, or the second database would lock the first one's tool out.
        await RunAsync(admin, $"ALTER ROLE {PostgresSchema.AppRoleName} LOGIN PASSWORD '{RunPassword ??= password}' CONNECTION LIMIT -1");
        if (!withTable)
        {
            await RunAsync(admin, "DROP TABLE recipevault.documents");
        }

        var connection = new NpgsqlConnectionStringBuilder
        {
            Host = server.Host, Port = server.Port, Database = name, Username = PostgresSchema.AppRoleName, Password = RunPassword,
        };
        return new TestDatabase(name, admin, connection.ConnectionString, clock);
    }

    /// <summary>SQL as the superuser; <paramref name="values"/> are $1, $2 and so on.</summary>
    public async Task<int> RunAsync(string sql, params object[] values)
    {
        await using var command = Command(sql, values);
        return await command.ExecuteNonQueryAsync();
    }

    public async Task<T> ValueAsync<T>(string sql, params object[] values)
    {
        await using var command = Command(sql, values);
        return (T)(await command.ExecuteScalarAsync())!;
    }

    public Task<long> CountAsync() => ValueAsync<long>("SELECT count(*) FROM recipevault.documents");

    public Task<string> BodyAsync(string partition, string id) =>
        ValueAsync<string>("SELECT body FROM recipevault.documents WHERE partition = $1 AND id = $2", partition, id);

    /// <summary>Every column of every row, to compare before and after.</summary>
    public Task<string> EverythingAsync() =>
        ValueAsync<string>("SELECT coalesce(string_agg(d::text, chr(10) ORDER BY partition, id), '') FROM recipevault.documents d");

    /// <summary>Ends the tool's connections, as a restart of the database does.</summary>
    public Task EndConnectionsAsync() =>
        RunAsync("SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity WHERE datname = $1 AND usename = $2", _name, PostgresSchema.AppRoleName);

    public async ValueTask DisposeAsync()
    {
        await _stores.DisposeAsync();
        await _source.DisposeAsync();
        await Admin.DisposeAsync();
    }

    /// <summary>The same time for the stores, but real waits: their limit on a call would end at once on a clock that skips.</summary>
    private sealed class TimeOnly(TimeProvider clock) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => clock.GetUtcNow();
    }

    private static string? RunPassword { get; set; }

    private NpgsqlCommand Command(string sql, object[] values)
    {
        var command = Admin.CreateCommand(sql);
        foreach (var value in values)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = value });
        }

        return command;
    }

    private static async Task RunAsync(NpgsqlDataSource admin, string sql)
    {
        await using var command = admin.CreateCommand(sql);
        await command.ExecuteNonQueryAsync();
    }
}
