using System.Security.Cryptography;
using Npgsql;
using NpgsqlTypes;
using RecipeVault.Infrastructure.Postgres;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>
/// A database for one test, beside the fixture's in the same server: a backup holds all of a database, so a
/// shared one would put other tests' documents into it.
/// </summary>
internal sealed class BackupDatabase : IAsyncDisposable
{
    private BackupDatabase(NpgsqlDataSource admin, PostgresOptions options, string name)
    {
        Admin = admin;
        Options = options;
        Source = PostgresConnections.Create(options);
        Name = name;
    }

    public string Name { get; }

    public NpgsqlDataSource Admin { get; }

    /// <summary>As the app's role.</summary>
    public PostgresOptions Options { get; }

    /// <summary>Signed in as the app's role.</summary>
    public NpgsqlDataSource Source { get; }

    public static async Task<BackupDatabase> CreateAsync(PostgresFixture fixture)
    {
        var name = $"rvb_{Guid.NewGuid():N}";
        await fixture.AdminAsync($"CREATE DATABASE {name}");
        var server = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable(PostgresFixture.ConnectionVariable)) { Database = name };
        var app = new NpgsqlConnectionStringBuilder(fixture.Options.ConnectionString) { Database = name };
        var database = new BackupDatabase(
            NpgsqlDataSource.Create(server),
            new PostgresOptions { ConnectionString = app.ConnectionString },
            name);
        await database.RunAsync(PostgresSchema.Tables);
        await database.RunAsync(PostgresSchema.AppRole);
        return database;
    }

    public async Task RunAsync(string sql)
    {
        await using var command = Admin.CreateCommand(sql);
        await command.ExecuteNonQueryAsync();
    }

    /// <summary>Every column of every document, as one text to compare.</summary>
    public async Task<string> EverythingAsync()
    {
        await using var command = Admin.CreateCommand(
            "SELECT coalesce(string_agg(d::text, chr(10) ORDER BY partition, id), '') FROM recipevault.documents d");
        return (string)(await command.ExecuteScalarAsync())!;
    }

    /// <summary>Stores a document at a new version, over any that has its id.</summary>
    public async Task PutAsync(string partition, string id, string body = "{}", byte[]? data = null, DateTimeOffset? expiresAt = null)
    {
        await using var command = Admin.CreateCommand(
            """
            INSERT INTO recipevault.documents (partition, id, doc_type, body, data, sort_key, version, updated_at, expires_at)
            VALUES ($1, $2, 'recipe', $3, $4, '2026-12-31T10:00:00.000Z', $5, now(), $6)
            ON CONFLICT (partition, id) DO UPDATE SET
                body = excluded.body, data = excluded.data, version = excluded.version, expires_at = excluded.expires_at
            """);
        command.Parameters.Add(new NpgsqlParameter { Value = partition });
        command.Parameters.Add(new NpgsqlParameter { Value = id });
        command.Parameters.Add(new NpgsqlParameter { Value = body });
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Bytea, Value = (object?)data ?? DBNull.Value });
        command.Parameters.Add(new NpgsqlParameter { Value = $"\"{Guid.NewGuid():N}\"" });
        command.Parameters.Add(new NpgsqlParameter
        {
            NpgsqlDbType = NpgsqlDbType.TimestampTz, Value = (object?)expiresAt?.ToUniversalTime() ?? DBNull.Value,
        });
        await command.ExecuteNonQueryAsync();
    }

    /// <summary>Pictures of made-up bytes, which do not get smaller, so the file is of a known size at least.</summary>
    public async Task PutPicturesAsync(int count, int bytesEach)
    {
        for (var i = 0; i < count; i++)
        {
            await PutAsync("user-pictures", $"photo-{i:D5}", data: RandomNumberGenerator.GetBytes(bytesEach));
        }
    }

    public async ValueTask DisposeAsync()
    {
        await Source.DisposeAsync();
        await Admin.DisposeAsync();
    }
}
