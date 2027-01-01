using System.Net;
using Microsoft.Extensions.Logging;
using Npgsql;
using Xunit;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// What the log holds when the database fails in a way that is logged as an error. The rule of the move to
/// PostgreSQL: every driver error is logged as its type and code only, because the server's text can quote what
/// somebody wrote, and the driver's names the server. FailureTests looks at the failures that are warnings.
/// </summary>
public sealed class LogTests
{
    private const string InternalError = """{"error":"Internal server error."}""";

    /// <summary>Every statement of the app on the table fails like this from now on, with a text that quotes a user.</summary>
    private static Task BreakAsync(TestDatabase database, string code) => database.RunAsync(
        $"""
        CREATE FUNCTION recipevault.fail() RETURNS boolean LANGUAGE plpgsql STABLE AS $$
        BEGIN
            RAISE EXCEPTION 'value "SECRET-VALUE" is wrong' USING ERRCODE = '{code}', DETAIL = 'SECRET-DETAIL', HINT = 'SECRET-HINT';
        END $$;
        ALTER TABLE recipevault.documents ENABLE ROW LEVEL SECURITY;
        CREATE POLICY broken ON recipevault.documents USING (recipevault.fail()) WITH CHECK (recipevault.fail());
        """);

    /// <summary>The first is a bug of ours, the second a wrong set-up, the third what a server says that has no better word.</summary>
    [Theory]
    [InlineData("22P02")]
    [InlineData("42501")]
    [InlineData("XX000")]
    public async Task An_error_that_is_not_the_stores_state_is_a_500_and_logged_by_its_type_and_code(string code)
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);
        await BreakAsync(database, code);

        foreach (var (method, json) in new[] { ("GET", null), ("POST", RecipeJson("SECRET-TITLE")) })
        {
            using var answer = await api.SendAsync(method, "/api/recipes", Alice, json);
            await answer.AssertStatusAsync(HttpStatusCode.InternalServerError);
            Assert.Equal(InternalError, await answer.Content.ReadAsStringAsync());
        }

        var errors = api.Logs.Where(r => r.Level == LogLevel.Error).ToList();
        Assert.Equal(2, errors.Count);
        api.AssertLogsTellNothing();
        Assert.All(errors, entry => Assert.Contains(code, entry.Message, StringComparison.Ordinal));
    }

    /// <summary>A failure of the store's state inside a statement, whose text quotes a user: a warning with the code.</summary>
    [Theory]
    [InlineData("53100", HttpStatusCode.ServiceUnavailable)]
    [InlineData("40P01", HttpStatusCode.ServiceUnavailable)]
    [InlineData("55P03", HttpStatusCode.TooManyRequests)]
    public async Task An_error_that_is_the_stores_state_is_logged_by_its_code(string code, HttpStatusCode status)
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);
        await BreakAsync(database, code);

        using var answer = await api.SendAsync("GET", "/api/recipes", Alice);

        await answer.AssertStatusAsync(status);
        Assert.Single(api.Logs, r => r.Level == LogLevel.Warning && r.Message.Contains("SQLSTATE " + code, StringComparison.Ordinal));
        api.AssertLogsTellNothing();
    }

    /// <summary>
    /// Whoever reads this has to mend it, so it must send them to the right place: there is no managed identity
    /// that signs in to PostgreSQL, only the password in Postgres:ConnectionString.
    /// </summary>
    [Fact]
    public async Task A_refused_password_is_an_error_that_names_the_setting_to_check()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = Start(new NpgsqlConnectionStringBuilder(database.App.ConnectionString) { Password = "SECRET-WRONG-PASSWORD" });

        using var answer = await api.SendAsync("GET", "/api/recipes", Alice);

        await answer.AssertStatusAsync(HttpStatusCode.ServiceUnavailable);
        Assert.False(answer.Headers.Contains("Retry-After"));
        var entry = Assert.Single(api.Logs, r => r.Level == LogLevel.Error);
        Assert.Null(entry.Exception);
        Assert.DoesNotContain("SECRET", entry.Message, StringComparison.Ordinal);
        Assert.EndsWith(
            "the store refused the app's sign-in (PostgresException); if this goes on, check Postgres:ConnectionString (role and password) or, with Cosmos DB, the managed identity",
            entry.Message,
            StringComparison.Ordinal);
    }

    /// <summary>
    /// The store check at start-up gives up after four attempts and logs one error. The address of the server is
    /// part of the connection string, and on Neon it is half of what somebody needs to get in.
    /// </summary>
    [Theory]
    [InlineData(null)]
    [InlineData("53000")]
    public async Task A_database_that_is_missing_at_start_up_is_logged_without_its_address_or_its_words(string? refusal)
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var proxy = new FaultProxy(database.App);
        if (refusal is null)
        {
            await proxy.StopServerAsync();
        }
        else
        {
            proxy.RefuseWith(refusal);
        }

        using var api = Start(proxy.App);
        await api.UntilStoreCheckAsync("failed");

        Assert.Equal("unavailable", (await api.GetAsync("/api/health")).Text("status"));
        var entry = Assert.Single(api.Logs, r => r.Level == LogLevel.Error);
        api.AssertLogsTellNothing();
        Assert.DoesNotContain($":{proxy.Port}", $"{entry.Message} {entry.Exception}", StringComparison.Ordinal);
    }
}
