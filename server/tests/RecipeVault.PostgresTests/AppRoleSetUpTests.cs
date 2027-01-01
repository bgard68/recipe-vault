using Npgsql;
using RecipeVault.Infrastructure.Postgres;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// The script that makes the app's role, on a role that has changed since and as another set-up user than a
/// superuser. Each test runs it for a role of its own name, because the app's own role is in use.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class AppRoleSetUpTests(PostgresFixture fixture) : IAsyncLifetime
{
    private readonly string _role = $"rv_role_{Guid.NewGuid():N}";

    private string Script => PostgresSchema.AppRole.Replace(PostgresSchema.AppRoleName, _role, StringComparison.Ordinal);

    public Task InitializeAsync() => fixture.AdminAsync(Script);

    public async Task DisposeAsync()
    {
        await fixture.AdminAsync($"DROP OWNED BY {_role}");
        await fixture.AdminAsync($"DROP ROLE {_role}");
    }

    private Task<string> AttributesAsync() =>
        fixture.AdminValueAsync<string>(
            """
            SELECT concat_ws(' ',
                CASE WHEN rolcanlogin THEN 'login' END, CASE WHEN rolsuper THEN 'super' END, CASE WHEN rolcreatedb THEN 'createdb' END,
                CASE WHEN rolcreaterole THEN 'createrole' END, CASE WHEN rolinherit THEN 'inherit' END,
                CASE WHEN rolreplication THEN 'replication' END, CASE WHEN rolbypassrls THEN 'bypassrls' END)
            FROM pg_roles WHERE rolname = $1
            """,
            _role);

    /// <summary>Its settings for every database and for this one.</summary>
    private Task<string> SettingsAsync() =>
        fixture.AdminValueAsync<string>(
            """
            SELECT coalesce(string_agg(setting, ' ' ORDER BY setting), '')
            FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole CROSS JOIN unnest(s.setconfig) AS setting
            WHERE r.rolname = $1
            """,
            _role);

    private Task<string> RightsAsync() =>
        fixture.AdminValueAsync<string>(
            "SELECT string_agg(privilege_type, ' ' ORDER BY privilege_type) FROM information_schema.role_table_grants WHERE grantee = $1", _role);

    [Fact]
    public async Task A_second_run_takes_back_what_the_role_was_given_and_leaves_its_sign_in()
    {
        const string settings = "idle_in_transaction_session_timeout=30s transaction_timeout=60s";
        Assert.Equal(("", settings), (await AttributesAsync(), await SettingsAsync()));
        await fixture.AdminAsync($"ALTER ROLE {_role} LOGIN SUPERUSER CREATEDB CREATEROLE INHERIT REPLICATION BYPASSRLS");
        await fixture.AdminAsync($"ALTER ROLE {_role} SET transaction_timeout = 0");
        await fixture.AdminAsync($"ALTER ROLE {_role} SET search_path = elsewhere");
        var database = await fixture.AdminValueAsync<string>("SELECT current_database()::text");
        await fixture.AdminAsync($"ALTER ROLE {_role} IN DATABASE {database} SET idle_in_transaction_session_timeout = 0");
        await fixture.AdminAsync($"GRANT TRUNCATE, TRIGGER ON recipevault.documents TO {_role}");
        Assert.Equal("login super createdb createrole inherit replication bypassrls", await AttributesAsync());

        await fixture.AdminAsync(Script);

        Assert.Equal(("login", settings), (await AttributesAsync(), await SettingsAsync()));
        Assert.Equal("DELETE INSERT SELECT UPDATE", await RightsAsync());
    }

    [Fact]
    public async Task A_role_that_is_a_member_of_another_one_stops_the_script_and_nothing_is_changed()
    {
        await fixture.AdminAsync($"GRANT pg_write_all_data TO {_role}");
        await fixture.AdminAsync($"ALTER ROLE {_role} CREATEDB");

        var stopped = await Assert.ThrowsAsync<PostgresException>(() => fixture.AdminAsync(Script));

        Assert.Equal(PostgresErrorCodes.RaiseException, stopped.SqlState);
        Assert.Contains("is a member of pg_write_all_data", stopped.MessageText, StringComparison.Ordinal);
        Assert.Equal("createdb", await AttributesAsync());

        await fixture.AdminAsync($"REVOKE pg_write_all_data FROM {_role}");
        await fixture.AdminAsync(Script);
        Assert.Equal("", await AttributesAsync());
    }

    /// <summary>
    /// As on Neon, where nobody gets to be a superuser. Such a user becomes an administrator of the role it
    /// makes, which is no reason to stop. It cannot take large objects away from everybody: the script says so.
    /// </summary>
    [Fact]
    public async Task A_set_up_user_who_is_no_superuser_can_run_both_scripts_twice()
    {
        var name = $"rv_setup_{Guid.NewGuid():N}";
        var password = Guid.NewGuid().ToString("N");
        var appRole = $"{name}_app";
        await fixture.AdminAsync($"CREATE ROLE {name} LOGIN CREATEROLE PASSWORD '{password}'");
        await fixture.AdminAsync($"CREATE DATABASE {name} OWNER {name}");
        try
        {
            var server = new NpgsqlConnectionStringBuilder(fixture.Options.ConnectionString)
            {
                Database = name, Username = name, Password = password, Pooling = false,
            };
            await using var source = NpgsqlDataSource.Create(server);
            for (var run = 0; run < 2; run++)
            {
                foreach (var script in new[]
                {
                    PostgresSchema.Tables, PostgresSchema.AppRole.Replace(PostgresSchema.AppRoleName, appRole, StringComparison.Ordinal),
                })
                {
                    await using var command = source.CreateCommand(script);
                    await command.ExecuteNonQueryAsync();
                }
            }

            await using var rights = source.CreateCommand(
                $"""
                SELECT concat_ws(' ',
                    has_table_privilege('{appRole}', 'recipevault.documents', 'SELECT'),
                    has_table_privilege('{appRole}', 'recipevault.documents', 'TRUNCATE'),
                    has_schema_privilege('{appRole}', 'recipevault', 'CREATE'),
                    has_database_privilege('{appRole}', current_database(), 'TEMPORARY'),
                    has_function_privilege('{appRole}', 'pg_catalog.lo_create(oid)', 'EXECUTE'))
                """);
            Assert.Equal("t f f f t", await rights.ExecuteScalarAsync());
        }
        finally
        {
            await fixture.AdminAsync($"DROP DATABASE {name} WITH (FORCE)");
            await fixture.AdminAsync($"DROP ROLE IF EXISTS {appRole}");
            await fixture.AdminAsync($"DROP ROLE {name}");
        }
    }
}
