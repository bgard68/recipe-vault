using System.Data.Common;
using System.Net;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using RecipeVault.WebApi.Http;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// An error of the database that is no state of the store is a 500, logged by type, code and stack alone: its
/// text can quote what a user wrote. Every other unhandled error is logged whole, as it always was.
/// </summary>
public sealed class DatabaseErrorLogTests
{
    /// <summary>As the database's driver throws it, with a text that quotes a user.</summary>
    private sealed class FakeDbException(string? code) : DbException("SECRET value \"SECRET\" is wrong")
    {
        public override string? SqlState => code;
    }

    public static TheoryData<Exception, string> DatabaseErrors => new()
    {
        { new FakeDbException("42P01"), "FakeDbException 42P01" },
        { new FakeDbException(null), "FakeDbException" },
        { new InvalidOperationException("SECRET", new FakeDbException("42501")), "InvalidOperationException, FakeDbException 42501" },
        {
            new InvalidOperationException("SECRET", new ArgumentException("SECRET", new FakeDbException("XX000"))),
            "InvalidOperationException, ArgumentException, FakeDbException XX000"
        },
        {
            new AggregateException("SECRET", new InvalidOperationException("SECRET"), new ArgumentException("SECRET", new FakeDbException("22P02"))),
            "AggregateException, InvalidOperationException, ArgumentException, FakeDbException 22P02"
        },
    };

    [Theory]
    [MemberData(nameof(DatabaseErrors))]
    public async Task A_database_error_is_logged_by_type_code_and_stack_without_its_text(Exception error, string described)
    {
        var entry = await LoggedForAsync(error);

        Assert.Null(entry.Exception);
        Assert.Contains($"GET /api/recipes", entry.Message, StringComparison.Ordinal);
        Assert.Equal(described, entry.GetStructuredStateValue("Error"));
        Assert.Contains(nameof(InMemoryRecipeRepository), entry.GetStructuredStateValue("Stack"), StringComparison.Ordinal);
        Assert.DoesNotContain("SECRET", entry.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(entry.StructuredState ?? [], pair => pair.Value?.Contains("SECRET", StringComparison.Ordinal) == true);
    }

    public static TheoryData<Exception> OtherErrors => new()
    {
        new InvalidOperationException("a bug"),
        new InvalidOperationException("a bug", new ArgumentException("inside")),
        new AggregateException("bugs", new InvalidOperationException("one"), new ArgumentException("two")),
    };

    [Theory]
    [MemberData(nameof(OtherErrors))]
    public async Task Any_other_error_is_still_logged_whole(Exception error)
    {
        var entry = await LoggedForAsync(error);

        Assert.Same(error, entry.Exception);
        Assert.StartsWith("Unhandled error in GET /api/recipes (trace ", entry.Message, StringComparison.Ordinal);
    }

    /// <summary>A code comes from the server, so it cannot start a log line of its own either.</summary>
    [Fact]
    public void A_code_cannot_break_the_log_line() =>
        Assert.Equal("FakeDbException 42_P01", DatabaseError.Describe(new FakeDbException("42\nP01")));

    [Fact]
    public async Task A_refused_sign_in_names_what_to_check_for_either_database()
    {
        using var api = TestApi.LocalDev();
        api.Repository.FailWith = new RecipeStoreException(
            RecipeStoreFailureKind.Unavailable, retryAfter: null, "SQLSTATE 28P01", new FakeDbException("28P01")) { CredentialFailed = true };

        using var response = await api.Client.GetAsync("/api/recipes");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        var entry = Assert.Single(api.ErrorLogs());
        Assert.Null(entry.Exception);
        Assert.Contains("(FakeDbException)", entry.Message, StringComparison.Ordinal);
        Assert.Contains("Postgres:ConnectionString", entry.Message, StringComparison.Ordinal);
        Assert.Contains("with Cosmos DB, the managed identity", entry.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("SECRET", entry.Message, StringComparison.Ordinal);
    }

    private static async Task<FakeLogRecord> LoggedForAsync(Exception error)
    {
        using var api = TestApi.LocalDev();
        api.Repository.FailWith = error;

        using var response = await api.Client.GetAsync("/api/recipes");

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.Equal("{\"error\":\"Internal server error.\"}", await response.Content.ReadAsStringAsync());
        var entry = Assert.Single(api.ErrorLogs());
        Assert.Equal(LogLevel.Error, entry.Level);
        return entry;
    }
}
