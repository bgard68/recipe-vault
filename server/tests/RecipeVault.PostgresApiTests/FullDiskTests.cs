using System.Net;
using Npgsql;
using Xunit;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// Alone: while a disk is full the whole server fails at a checkpoint, and every DROP DATABASE asks for one, so
/// any test that ended in that moment would fail with "checkpoint request failed".
/// </summary>
[Collection(MeasuredCollection.Name)]
public sealed class FullDiskTests
{
    /// <summary>A real full disk: the database's own small one. What frees space must still work.</summary>
    [Fact]
    public async Task A_full_disk_is_a_503_and_reading_and_deleting_still_work()
    {
        await using var database = await SmallDisk.CreateAsync();
        using var api = await StartAsync(database);
        await api.GetAsync("/api/recipes", Alice);
        var (id, _) = await api.CreateAsync(Alice);
        await SmallDisk.FillAsync(database);

        HttpResponseMessage refused;
        var saved = 0;
        do
        {
            refused = await api.SendAsync("PUT", $"/api/recipes/{id}/photo", Alice, photo: Photo((byte)(++saved), bytes: 90_000));
        }
        while (refused.IsSuccessStatusCode && saved < 100);

        await refused.AssertStatusAsync(HttpStatusCode.ServiceUnavailable);
        Assert.Equal(FailureTests.Unavailable, await refused.Content.ReadAsStringAsync());
        Assert.Equal("5", Assert.Single(refused.Headers.GetValues("Retry-After")));
        Assert.Contains(api.Logs, r => r.Message.Contains("SQLSTATE 53100", StringComparison.Ordinal));
        Assert.Equal("SECRET-TITLE", (await api.GetAsync($"/api/recipes/{id}", Alice)).Text("title"));
        using var deleted = await api.SendAsync("DELETE", "/api/me/data", Alice, confirm: DeleteRecipes);
        Assert.Equal(8, (await deleted.JsonAsync()).GetProperty("deletedCount").GetInt32());
        api.AssertLogsTellNothing();
    }

    private static class SmallDisk
    {
        /// <summary>In the small disk that scripts/postgres-tests.sh gives its container.</summary>
        public static async Task<TestDatabase> CreateAsync()
        {
            await using (var server = NpgsqlDataSource.Create(Environment.GetEnvironmentVariable("RECIPEVAULT_POSTGRES_TESTS")!))
            {
                await using var find = server.CreateCommand("SELECT count(*) FROM pg_tablespace WHERE spcname = 'small'");
                if ((long)(await find.ExecuteScalarAsync())! == 0)
                {
                    await using var create = server.CreateCommand("CREATE TABLESPACE small LOCATION '/small'");
                    await create.ExecuteNonQueryAsync();
                }
            }

            return await TestDatabase.CreateAsync("small");
        }

        /// <summary>Until less than a megabyte is free.</summary>
        public static async Task FillAsync(TestDatabase database)
        {
            for (var i = 0; i < 100; i++)
            {
                try
                {
                    await database.RunAsync(
                        """
                        INSERT INTO recipevault.documents (partition, id, doc_type, body, data, version, updated_at)
                        VALUES ('filler', $1, 'filler', '{}', $2, '"x"', now())
                        """,
                        $"f-{i}",
                        new byte[1_000_000]);
                }
                catch (PostgresException full) when (full.SqlState == PostgresErrorCodes.DiskFull)
                {
                    // What this is for: there is no room for another one.
                    return;
                }
            }

            Assert.Fail("The small disk did not fill up. Was the server started by scripts/postgres-tests.sh?");
        }
    }
}
