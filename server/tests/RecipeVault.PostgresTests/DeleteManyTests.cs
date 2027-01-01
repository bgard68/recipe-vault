using Npgsql;
using RecipeVault.Infrastructure.Postgres;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>The two statements that delete several documents: whose they take, and in which order they lock them.</summary>
[Collection(PostgresCollection.Name)]
public sealed class DeleteManyTests(PostgresFixture fixture)
{
    private const string Kind = "test-kind";

    private static readonly CancellationToken None = CancellationToken.None;

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Only_the_documents_of_the_one_partition_are_deleted(bool byIds)
    {
        var (me, other) = (TestRecipes.NewUserId("me"), TestRecipes.NewUserId("other"));
        foreach (var user in new[] { me, other })
        {
            await fixture.Database.WriteAsync(
                user, (d, t) => d.InsertMissingAsync([new("a", Kind, "{}"), new("b", Kind, "{}"), new("c", "other-kind", "{}")], t), None);
        }

        var before = await fixture.EverythingOfAsync(other);

        await fixture.Database.WriteAsync(
            me,
            async (documents, token) =>
            {
                await (byIds ? documents.DeleteManyAsync(["a", "b"], token) : documents.DeleteKindAsync(Kind, token));
                return true;
            },
            None);

        Assert.Equal(1, await fixture.RowsOfAsync(me));
        Assert.Equal(before, await fixture.EverythingOfAsync(other));
    }

    /// <summary>
    /// Two that lock in different orders can block each other. Here b comes before a in the table, and the
    /// database is told to read the table in its own order, as it may choose to at any time. The call waits
    /// for a, which another connection holds, and must not have b by then.
    /// </summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task They_are_locked_in_the_order_of_their_ids_whatever_their_order_in_the_table(bool byIds)
    {
        var user = await WithTheLaterIdFirstAsync();
        await using var holder = await Holder.StartAsync(fixture);
        await holder.ChangeAsync(user, "a");
        await using var connection = await fixture.Source.OpenConnectionAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        await using (var plan = new NpgsqlCommand(
            "SET LOCAL enable_indexscan = off; SET LOCAL enable_bitmapscan = off; SET LOCAL enable_indexonlyscan = off", connection, transaction))
        {
            await plan.ExecuteNonQueryAsync();
        }

        var writer = new DocumentWriter(connection, user, TimeProvider.System);
        var call = Task.Run(() => byIds ? writer.DeleteManyAsync(["b", "a"], None) : writer.DeleteKindAsync(Kind, None));
        await fixture.UntilBlockedAsync();

        Assert.Equal(
            "b",
            await fixture.AdminValueAsync<string>(
                """
                SELECT coalesce(string_agg(id::text, ' '), 'none')
                FROM (SELECT id FROM recipevault.documents WHERE partition = $1 FOR UPDATE SKIP LOCKED) AS unlocked
                """,
                user));

        await holder.CommitAsync();
        await call;
        await transaction.CommitAsync();
        Assert.Equal(0, await fixture.RowsOfAsync(user));
    }

    /// <summary>A row goes where there is room, which can be before the last one, so this looks where it went.</summary>
    private async Task<string> WithTheLaterIdFirstAsync()
    {
        for (var attempt = 0; attempt < 100; attempt++)
        {
            var user = TestRecipes.NewUserId("order");
            await fixture.PutAsync(user, "b", Kind, []);
            await fixture.PutAsync(user, "a", Kind, []);
            if (await fixture.AdminValueAsync<string>(
                "SELECT string_agg(id::text, '' ORDER BY ctid) FROM recipevault.documents WHERE partition = $1", user) == "ba")
            {
                return user;
            }
        }

        throw new InvalidOperationException("In 100 attempts the second row never came after the first in the table.");
    }
}
