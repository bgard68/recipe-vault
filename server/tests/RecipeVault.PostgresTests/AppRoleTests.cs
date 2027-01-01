using Npgsql;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>What the role the app signs in with may do, signed in as that role, and what it may not.</summary>
[Collection(PostgresCollection.Name)]
public sealed class AppRoleTests(PostgresFixture fixture)
{
    [Theory]
    [InlineData("CREATE TABLE recipevault.extra (id int)")]
    [InlineData("CREATE TABLE public.extra (id int)")]
    [InlineData("CREATE TEMPORARY TABLE extra (id int)")]
    [InlineData("CREATE SCHEMA extra")]
    [InlineData("CREATE ROLE extra")]
    [InlineData("CREATE DATABASE extra")]
    [InlineData("CREATE INDEX extra ON recipevault.documents (version)")]
    [InlineData("CREATE FUNCTION public.extra() RETURNS int LANGUAGE sql AS 'SELECT 1'")]
    [InlineData("ALTER TABLE recipevault.documents ADD COLUMN extra int")]
    [InlineData("ALTER TABLE recipevault.documents DISABLE TRIGGER ALL")]
    [InlineData("DROP TABLE recipevault.documents")]
    [InlineData("DROP SCHEMA recipevault CASCADE")]
    [InlineData("TRUNCATE recipevault.documents")]
    [InlineData("SELECT lo_create(0)")]
    [InlineData("SELECT lo_creat(-1)")]
    [InlineData("SELECT lo_from_bytea(0, 'abc')")]
    [InlineData("SELECT rolpassword FROM pg_authid")]
    [InlineData("COPY recipevault.documents TO PROGRAM 'cat'")]
    public async Task The_apps_role_cannot(string sql)
    {
        await using var command = fixture.Source.CreateCommand(sql);

        var refused = await Assert.ThrowsAsync<PostgresException>(() => command.ExecuteNonQueryAsync());

        Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, refused.SqlState);
    }

    [Fact]
    public async Task The_apps_role_has_exactly_four_rights_on_the_one_table_and_owns_nothing()
    {
        Assert.Equal(
            "documents:DELETE,documents:INSERT,documents:SELECT,documents:UPDATE",
            await fixture.AdminValueAsync<string>(
                """
                SELECT string_agg(table_name || ':' || privilege_type, ',' ORDER BY table_name, privilege_type)
                FROM information_schema.role_table_grants WHERE grantee = 'recipevault_app'
                """));
        Assert.Equal(0L, await fixture.AdminValueAsync<long>(
            "SELECT count(*) FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'recipevault_app'"));
        Assert.Equal(1L, await fixture.AdminValueAsync<long>(
            "SELECT count(*) FROM pg_roles WHERE rolname = 'recipevault_app' AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)"));
    }

    [Fact]
    public async Task The_set_up_can_run_again_and_keeps_what_is_stored()
    {
        var user = TestRecipes.NewUserId("again");
        await fixture.PutAsync(user, "r-1", "recipe", new() { ["id"] = "r-1" });
        var before = await fixture.EverythingOfAsync(user);

        await fixture.RunSetUpAsync();

        Assert.Equal(before, await fixture.EverythingOfAsync(user));
        Assert.Equal(1, await fixture.Database.ReadAsync(user, (documents, token) => documents.CountAsync("recipe", token), default));
    }

    [Fact]
    public async Task A_forgotten_transaction_of_the_app_is_ended_by_the_server()
    {
        await using var command = fixture.Source.CreateCommand(
            "SELECT current_setting('idle_in_transaction_session_timeout') || ' ' || current_setting('transaction_timeout')");

        Assert.Equal("30s 1min", await command.ExecuteScalarAsync());
    }
}
