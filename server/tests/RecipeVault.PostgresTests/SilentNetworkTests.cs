using System.Diagnostics;
using Npgsql;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Postgres;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// A network that loses everything without a word, in real time: the answer comes within the limit of one call,
/// and the connection is never used again. The calls of one test run side by side, because each takes its time.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class SilentNetworkTests(PostgresFixture fixture)
{
    private const string Kind = "test-kind";

    private static readonly CancellationToken None = CancellationToken.None;

    [Fact]
    public async Task A_network_that_falls_silent_is_unavailable_within_the_limit_and_its_connection_is_not_used_again()
    {
        var user = TestRecipes.NewUserId("silent");

        await Task.WhenAll(
            AssertAsync("read", (database, proxy) =>
            {
                proxy.IsSilent = true;
                return database.ReadAsync(user, (d, t) => d.CountAsync(Kind, t), None);
            }),
            AssertAsync("long read", (database, proxy) =>
            {
                proxy.IsSilent = true;
                return database.ReadLongAsync(user, (d, t) => d.CountAsync(Kind, t), None);
            }),
            AssertAsync("write", (database, proxy) =>
            {
                proxy.IsSilent = true;
                return database.WriteAsync(user, (d, t) => d.DeleteAsync("x", t), None);
            }),

            // The driver's own limits begin anew with each command, so here they end long after the call's.
            AssertAsync("write that was slow before", (database, proxy) => database.WriteAsync(
                user,
                async (documents, token) =>
                {
                    await documents.InsertAsync(new DocumentWrite("x", Kind, "{}"), token);
                    await Task.Delay(TimeSpan.FromSeconds(8), token);
                    proxy.IsSilent = true;
                    return await documents.CountAsync(Kind, token);
                },
                None)));

        Assert.Equal(0, await fixture.RowsOfAsync(user));
    }

    private async Task AssertAsync(string name, Func<PostgresDatabase, CutCommitProxy, Task> call)
    {
        // The driver tries to connect once, as it does with the settings that any other machine needs.
        var settings = new NpgsqlConnectionStringBuilder(fixture.Options.ConnectionString) { SslMode = SslMode.Disable };
        await using var proxy = new CutCommitProxy(settings.Host!, settings.Port);
        settings.Port = proxy.Port;
        await using var source = PostgresConnections.Create(new PostgresOptions { ConnectionString = settings.ConnectionString });
        int silent;
        await using (var connection = await source.OpenConnectionAsync())
        {
            silent = connection.ProcessID;
        }

        var time = Stopwatch.StartNew();
        var failure = await Assert.ThrowsAsync<RecipeStoreException>(() => call(new PostgresDatabase(source, TimeProvider.System), proxy));
        Assert.Equal((name, RecipeStoreFailureKind.Unavailable), (name, failure.Kind));
        Assert.True(time.Elapsed < PostgresCallLimit.MaxTime, $"{name}: the answer took {time.Elapsed}.");

        // The driver may still be at it. Afterwards the connection would be back in the pool, if it ever was.
        proxy.IsSilent = false;
        await Task.Delay(TimeSpan.FromSeconds(PostgresConnections.ConnectTimeoutSeconds));
        var open = new List<NpgsqlConnection>();
        try
        {
            for (var i = 0; i < PostgresConnections.MaxPoolSize; i++)
            {
                open.Add(await source.OpenConnectionAsync());
            }

            Assert.DoesNotContain(open, connection => connection.ProcessID == silent);
        }
        finally
        {
            foreach (var connection in open)
            {
                await connection.DisposeAsync();
            }
        }
    }

    /// <summary>What a request to cancel waits for too: one attempt, and not a second one without TLS.</summary>
    [Fact]
    public async Task Connecting_to_a_silent_server_with_the_settings_of_the_live_app_gives_up_after_ten_seconds()
    {
        var settings = new NpgsqlConnectionStringBuilder(fixture.Options.ConnectionString)
        {
            SslMode = SslMode.VerifyFull, ChannelBinding = ChannelBinding.Require,
        };
        await using var proxy = new CutCommitProxy(settings.Host!, settings.Port) { IsSilent = true };
        settings.Port = proxy.Port;
        await using var source = PostgresConnections.Create(new PostgresOptions { ConnectionString = settings.ConnectionString });

        var time = Stopwatch.StartNew();
        var failure = await Assert.ThrowsAsync<RecipeStoreException>(
            () => new PostgresDatabase(source, TimeProvider.System).ReadLongAsync("nobody", (d, t) => d.CountAsync(Kind, t), None));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, failure.Kind);
        Assert.InRange(time.Elapsed.TotalSeconds, 9, 13);
    }

    [Fact]
    public async Task A_call_that_finds_every_connection_taken_is_unavailable_after_ten_seconds()
    {
        await using var source = PostgresConnections.Create(fixture.Options);
        var taken = await Task.WhenAll(Enumerable.Range(0, PostgresConnections.MaxPoolSize).Select(_ => source.OpenConnectionAsync().AsTask()));
        try
        {
            var time = Stopwatch.StartNew();
            var failure = await Assert.ThrowsAsync<RecipeStoreException>(
                () => new PostgresDatabase(source, TimeProvider.System).ReadAsync("nobody", (d, t) => d.CountAsync(Kind, t), None));

            Assert.Equal(RecipeStoreFailureKind.Unavailable, failure.Kind);
            Assert.InRange(time.Elapsed.TotalSeconds, 9, 13);
        }
        finally
        {
            foreach (var connection in taken)
            {
                await connection.DisposeAsync();
            }
        }
    }
}
