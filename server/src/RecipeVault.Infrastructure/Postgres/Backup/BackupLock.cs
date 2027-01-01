using Npgsql;
using NpgsqlTypes;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>
/// Held in the database while a backup is made, so that of all instances of the app one makes it. It belongs
/// to the connection: if the app dies, the database lets go of it.
/// </summary>
internal sealed class BackupLock : IAsyncDisposable
{
    /// <summary>"rvbackup" as a number: the database's locks have no names.</summary>
    private const long Key = 0x72766261636B7570;

    private readonly NpgsqlConnection _connection;

    private BackupLock(NpgsqlConnection connection) => _connection = connection;

    /// <summary>Null when somebody else holds it. Does not wait.</summary>
    public static async Task<BackupLock?> TryTakeAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        await using var command = Command("SELECT pg_try_advisory_lock(@key)", connection);
        return await command.ExecuteScalarAsync(cancellationToken) is true ? new BackupLock(connection) : null;
    }

    /// <summary>At once, and not when the pool cleans the connection, which it does only at its next use.</summary>
    public async ValueTask DisposeAsync()
    {
        try
        {
            await using var command = Command("SELECT pg_advisory_unlock(@key)", _connection);
            await command.ExecuteNonQueryAsync(CancellationToken.None);
        }
        catch (Exception error) when (error is NpgsqlException or InvalidOperationException)
        {
            // The connection is lost or closed, and the lock went with it. Whatever broke the connection has
            // failed the backup by itself and is logged there; throwing here would hide it.
        }
    }

    private static NpgsqlCommand Command(string sql, NpgsqlConnection connection)
    {
        var command = new NpgsqlCommand(sql, connection);
        command.Parameters.AddWithValue("key", NpgsqlDbType.Bigint, Key);
        return command;
    }
}
