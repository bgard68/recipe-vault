using System.Net.Sockets;
using Microsoft.Extensions.Time.Testing;
using Npgsql;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Postgres;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>A database that is gone, busy or slow: what is tried again, what is not, and what the caller gets.</summary>
[Collection(PostgresCollection.Name)]
public sealed class FailureTests(PostgresFixture fixture)
{
    private static readonly CancellationToken None = CancellationToken.None;

    private readonly PostgresRecipeRepository _recipes = new(fixture.Database, TimeProvider.System);

    private static PostgresRecipeRepository Over(NpgsqlDataSource source) => new(new PostgresDatabase(source, TimeProvider.System), TimeProvider.System);

    private NpgsqlDataSource SourceWith(Action<NpgsqlConnectionStringBuilder> change)
    {
        var settings = new NpgsqlConnectionStringBuilder(fixture.Options.ConnectionString);
        change(settings);
        return PostgresConnections.Create(new PostgresOptions { ConnectionString = settings.ConnectionString });
    }

    /// <summary>As after the database slept: every connection in the pool is dead, and the user notices nothing.</summary>
    [Fact]
    public async Task Calls_on_connections_that_were_lost_meanwhile_still_succeed()
    {
        var user = TestRecipes.NewUserId("slept");
        await Task.WhenAll(Enumerable.Range(0, 6).Select(i => _recipes.UpsertAsync(TestRecipes.Make(user, $"r-{i}"), None)));

        await fixture.EndConnectionsAsync();
        Assert.Equal(6, await _recipes.CountByUserAsync(user, None));

        await fixture.EndConnectionsAsync();
        Assert.True(await _recipes.DeleteAsync(user, "r-0", None));
        Assert.Equal(5, await _recipes.CountByUserAsync(user, None));
    }

    [Fact]
    public async Task A_write_that_loses_its_connection_before_the_commit_runs_again_and_is_stored_once()
    {
        var user = TestRecipes.NewUserId("cut");
        var runs = 0;

        await fixture.Database.WriteAsync(
            user,
            async (documents, token) =>
            {
                Assert.True(await documents.InsertAsync(new DocumentWrite($"run-{++runs}", "test-kind", "{}"), token));
                if (runs == 1)
                {
                    await fixture.EndConnectionsAsync();
                }

                return await documents.CountAsync("test-kind", token);
            },
            None);

        Assert.Equal(2, runs);
        Assert.Equal(1, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task A_connection_that_is_lost_again_is_the_ports_exception_and_nothing_is_stored()
    {
        var user = TestRecipes.NewUserId("cut-twice");
        var runs = 0;

        var failure = await Assert.ThrowsAsync<RecipeStoreException>(() => fixture.Database.WriteAsync(
            user,
            async (documents, token) =>
            {
                runs++;
                await documents.InsertAsync(new DocumentWrite("x", "test-kind", "{}"), token);
                await fixture.EndConnectionsAsync();
                return await documents.CountAsync("test-kind", token);
            },
            None));

        Assert.Equal((RecipeStoreFailureKind.Unavailable, 2), (failure.Kind, runs));
        Assert.Equal(0, await fixture.RowsOfAsync(user));
    }

    /// <summary>It may have been done, and here it was. Trying again would report a save that worked as a conflict.</summary>
    [Fact]
    public async Task A_commit_whose_answer_is_lost_is_not_sent_again()
    {
        var settings = new NpgsqlConnectionStringBuilder(fixture.Options.ConnectionString);
        await using var proxy = new CutCommitProxy(settings.Host!, settings.Port);
        await using var source = SourceWith(s => s.Port = proxy.Port);
        var user = TestRecipes.NewUserId("commit");

        var failure = await Assert.ThrowsAsync<RecipeStoreException>(
            () => Over(source).AddRangeIfAbsentAsync(user, [TestRecipes.Make(user, "r-1")], None));

        Assert.Equal((RecipeStoreFailureKind.Unavailable, 1), (failure.Kind, proxy.Commits));

        // The client sends the same request again, which waits for the first if need be and finds what it saved.
        Assert.Null(await _recipes.AddRangeIfAbsentAsync(user, [TestRecipes.Make(user, "r-1")], None));
        Assert.Equal(1, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task No_database_is_unavailable()
    {
        await using var source = SourceWith(s => s.Port = 1);

        var failure = await Assert.ThrowsAsync<RecipeStoreException>(() => Over(source).CountByUserAsync("nobody", None));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, failure.Kind);
        Assert.False(failure.CredentialFailed);
    }

    [Fact]
    public async Task A_wrong_password_is_unavailable_and_marked_as_a_matter_of_credentials()
    {
        await using var source = SourceWith(s => s.Password = "WRONG-PASSWORD");

        var failure = await Assert.ThrowsAsync<RecipeStoreException>(() => Over(source).CountByUserAsync("nobody", None));

        Assert.True(failure.CredentialFailed);
        Assert.DoesNotContain("WRONG-PASSWORD", failure.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_server_without_a_free_connection_is_throttled()
    {
        await using var source = SourceWith(_ => { });
        await fixture.EndConnectionsAsync();
        await fixture.AdminAsync($"ALTER ROLE {PostgresSchema.AppRoleName} CONNECTION LIMIT 1");
        try
        {
            await using var only = await source.OpenConnectionAsync();

            var failure = await Assert.ThrowsAsync<RecipeStoreException>(() => Over(source).CountByUserAsync("nobody", None));

            Assert.Equal((RecipeStoreFailureKind.Throttled, PostgresFailures.BusyRetryAfter), (failure.Kind, failure.RetryAfter!.Value));
        }
        finally
        {
            await fixture.AdminAsync($"ALTER ROLE {PostgresSchema.AppRoleName} CONNECTION LIMIT -1");
        }
    }

    [Fact]
    public async Task A_call_that_waits_past_the_limit_is_unavailable_and_stores_nothing()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.UtcNow);
        var recipes = new PostgresRecipeRepository(new PostgresDatabase(fixture.Source, clock), clock);
        var user = TestRecipes.NewUserId("slow");
        var saved = await recipes.UpsertAsync(TestRecipes.Make(user, "r-1"), None);
        await using (var holder = await Holder.StartAsync(fixture))
        {
            await holder.RunAsync("SELECT 1 FROM recipevault.documents WHERE partition = $1 FOR UPDATE", user);
            var call = Task.Run(() => recipes.ReplaceAsync(saved.Recipe with { Title = "Late" }, saved.Version, None));
            await fixture.UntilBlockedAsync();

            clock.Advance(PostgresCallLimit.MaxTime);

            var failure = await Assert.ThrowsAsync<RecipeStoreException>(() => call);
            Assert.Equal(RecipeStoreFailureKind.Unavailable, failure.Kind);
        }

        Assert.Equal(saved.Version, (await recipes.GetForUpdateAsync(user, "r-1", None))!.Version);
    }

    [Fact]
    public async Task A_caller_that_cancels_gets_a_cancellation_and_nothing_is_stored()
    {
        var user = TestRecipes.NewUserId("cancel");
        var saved = await _recipes.UpsertAsync(TestRecipes.Make(user, "r-1"), None);
        using var caller = new CancellationTokenSource();
        await using (var holder = await Holder.StartAsync(fixture))
        {
            await holder.RunAsync("SELECT 1 FROM recipevault.documents WHERE partition = $1 FOR UPDATE", user);
            var call = Task.Run(() => _recipes.DeleteAsync(user, "r-1", caller.Token));
            await fixture.UntilBlockedAsync();
            await caller.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => call);
        }

        Assert.Equal(saved.Version, (await _recipes.GetForUpdateAsync(user, "r-1", None))!.Version);
    }

    [Fact]
    public async Task Work_that_throws_or_is_abandoned_leaves_nothing()
    {
        var user = TestRecipes.NewUserId("undone");
        await Assert.ThrowsAsync<FormatException>(() => fixture.Database.WriteAsync<bool>(
            user,
            async (documents, token) =>
            {
                await documents.InsertAsync(new DocumentWrite("x", "test-kind", "{}"), token);
                throw new FormatException();
            },
            None));
        Assert.Equal("answer", await fixture.Database.WriteAsync(
            user,
            async (documents, token) =>
            {
                await documents.InsertAsync(new DocumentWrite("x", "test-kind", "{}"), token);
                documents.Abandon();
                return "answer";
            },
            None));

        Assert.Equal(0, await fixture.RowsOfAsync(user));
    }

    [Theory]
    [InlineData("53000", "Unavailable")]
    [InlineData("53100", "Unavailable")]
    [InlineData("53200", "Unavailable")]
    [InlineData("53300", "Throttled")]
    [InlineData("55P03", "Throttled")]
    [InlineData("57P01", "Unavailable")]
    [InlineData("57P02", "Unavailable")]
    [InlineData("57P03", "Unavailable")]
    [InlineData("57P05", "Unavailable")]
    [InlineData("57014", "Unavailable")]
    [InlineData("25P03", "Unavailable")]
    [InlineData("25P04", "Unavailable")]
    [InlineData("25006", "Unavailable")]
    [InlineData("08006", "Unavailable")]
    [InlineData("40P01", "Unavailable")]
    [InlineData("58000", "Unavailable")]
    [InlineData("58030", "Unavailable")]
    [InlineData("58P01", "Unavailable")]
    [InlineData("XX000", null)]
    [InlineData("55000", null)]
    [InlineData("57P04", null)]
    [InlineData("42P01", null)]
    [InlineData("42501", null)]
    [InlineData("23505", null)]
    [InlineData("22021", null)]
    public void A_code_of_the_server_is_the_stores_state_or_a_fault_of_ours(string code, string? kind)
    {
        var translated = PostgresFailures.Translate(new PostgresException("text", "ERROR", "ERROR", code));

        Assert.Equal(kind, translated?.Kind.ToString());
        Assert.Equal(kind is null ? null : "SQLSTATE " + code, translated?.ActivityId);
    }

    [Fact]
    public void Failures_of_the_connection_are_the_stores_state_and_other_errors_are_not()
    {
        Assert.Equal(RecipeStoreFailureKind.Unavailable, PostgresFailures.Translate(new NpgsqlException("x", new TimeoutException()))!.Kind);
        Assert.Equal(RecipeStoreFailureKind.Unavailable, PostgresFailures.Translate(new NpgsqlException("x", new IOException()))!.Kind);
        Assert.Equal(RecipeStoreFailureKind.Unavailable, PostgresFailures.Translate(new SocketException())!.Kind);
        Assert.Null(PostgresFailures.Translate(new InvalidOperationException()));
        Assert.Null(PostgresFailures.Translate(new NpgsqlException("no cause")));
        Assert.False(PostgresFailures.IsConnectionLost(new NpgsqlException("x", new TimeoutException())));
    }
}
