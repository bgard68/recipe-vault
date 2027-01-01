using Npgsql;

namespace RecipeVault.PostgresTests;

/// <summary>
/// A second connection in an open transaction, to hold a store call at the critical point: what this has
/// changed and not yet committed makes the call wait, so a test decides what happens first. Undone when disposed.
/// </summary>
internal sealed class Holder : IAsyncDisposable
{
    private readonly NpgsqlConnection _connection;
    private readonly NpgsqlTransaction _transaction;

    private Holder(NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        _connection = connection;
        _transaction = transaction;
    }

    public static async Task<Holder> StartAsync(PostgresFixture fixture)
    {
        var connection = await fixture.Admin.OpenConnectionAsync();
        return new Holder(connection, await connection.BeginTransactionAsync());
    }

    /// <summary>Runs SQL in the transaction; <paramref name="values"/> are $1, $2 and so on.</summary>
    public async Task<int> RunAsync(string sql, params object[] values)
    {
        await using var command = new NpgsqlCommand(sql, _connection, _transaction);
        foreach (var value in values)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = value });
        }

        return await command.ExecuteNonQueryAsync();
    }

    /// <summary>Changes a document's version, as a save by somebody else does.</summary>
    public Task<int> ChangeAsync(string partition, string id) =>
        RunAsync("UPDATE recipevault.documents SET version = '\"theirs\"' WHERE partition = $1 AND id = $2", partition, id);

    public Task<int> DeleteAsync(string partition, string id) =>
        RunAsync("DELETE FROM recipevault.documents WHERE partition = $1 AND id = $2", partition, id);

    public Task<int> InsertAsync(string partition, string id, string docType, string body = "{}") =>
        RunAsync(
            "INSERT INTO recipevault.documents (partition, id, doc_type, body, version, updated_at) VALUES ($1, $2, $3, $4, '\"theirs\"', now())",
            partition, id, docType, body);

    public Task CommitAsync() => _transaction.CommitAsync();

    public async ValueTask DisposeAsync()
    {
        await _transaction.DisposeAsync();
        await _connection.DisposeAsync();
    }
}
