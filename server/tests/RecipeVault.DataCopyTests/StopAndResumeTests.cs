using RecipeVault.DataCopy;
using RecipeVault.DataCopy.Commands;
using RecipeVault.DataCopy.CosmosDb;
using Xunit;
using static RecipeVault.DataCopyTests.MadeUpData;

namespace RecipeVault.DataCopyTests;

[Collection(PostgresCollection.Name)]
public sealed class StopAndResumeTests
{
    [Fact]
    public async Task A_copy_to_PostgreSQL_that_was_stopped_goes_on_and_writes_each_document_once()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        using var stop = new CancellationTokenSource();
        var target = new InterruptedTarget(rig.Postgres.Documents, atInsert: 30, stop.CancelAsync);

        Assert.Equal(ExitCode.Stopped, await rig.RunAsync(CopyCommandName.Copy, to: target, cancellationToken: stop.Token));
        Assert.Equal(29, await rig.Postgres.CountAsync());
        Assert.Equal(ExitCode.Different, await rig.RunAsync(CopyCommandName.Compare));

        var rest = new InterruptedTarget(rig.Postgres.Documents, atInsert: 0, () => Task.CompletedTask);
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, to: rest, resume: true));
        Assert.Equal(rig.Cosmos.Documents.Count() - 29, rest.Inserts);
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare));

        // Once more changes nothing.
        var before = await rig.Postgres.EverythingAsync();
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, resume: true));
        Assert.Equal(before, await rig.Postgres.EverythingAsync());
    }

    [Fact]
    public async Task A_copy_to_Cosmos_DB_that_was_stopped_goes_on_and_writes_each_document_once()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        await rig.RunAsync(CopyCommandName.Copy);
        var back = new FakeCosmos(rig.Clock);
        var target = new CosmosDocuments(back, rig.Clock);
        using var stop = new CancellationTokenSource();

        Assert.Equal(ExitCode.Stopped, await rig.RunAsync(
            CopyCommandName.Copy, rig.Postgres.Documents, new InterruptedTarget(target, 20, stop.CancelAsync), cancellationToken: stop.Token));
        Assert.Equal(19, back.Creates);
        rig.Clock.Advance(TimeSpan.FromMinutes(5));
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, target, resume: true));

        Assert.Equal(rig.Cosmos.Documents.Count(), back.Creates);
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare, rig.Postgres.Documents, target));
    }

    [Fact]
    public async Task A_target_with_data_is_refused_without_resume()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        await rig.RunAsync(CopyCommandName.Copy);
        await rig.Postgres.RunAsync("DELETE FROM recipevault.documents WHERE partition = $1", Bob);
        var before = await rig.Postgres.EverythingAsync();

        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy));
        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, rig.CosmosDocuments));

        Assert.Equal(before, await rig.Postgres.EverythingAsync());
        Assert.Equal(0, rig.Cosmos.Creates);
    }

    [Theory]
    [InlineData("UPDATE recipevault.documents SET body = replace(body, 'Mix.', 'Stir.') WHERE id = 'recipe-pancakes'")]
    [InlineData("UPDATE recipevault.documents SET version = '\"another\"' WHERE id = 'recipe-pancakes'")]
    [InlineData("UPDATE recipevault.documents SET id = 'somebody-elses', body = replace(body, '\"recipe-pancakes\"', '\"somebody-elses\"') WHERE id = 'recipe-pancakes'")]
    public async Task Resume_refuses_a_target_that_is_not_the_start_of_this_copy_and_writes_nothing(string damage)
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        await rig.RunAsync(CopyCommandName.Copy);
        await rig.Postgres.RunAsync("DELETE FROM recipevault.documents WHERE partition = $1", Bob);
        Assert.Equal(1, await rig.Postgres.RunAsync(damage));
        var before = await rig.Postgres.EverythingAsync();

        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy, resume: true));

        Assert.Equal(before, await rig.Postgres.EverythingAsync());
    }

    [Fact]
    public async Task An_answer_that_was_lost_does_not_store_a_document_twice_or_stop_the_copy()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        await rig.RunAsync(CopyCommandName.Copy);
        var back = new FakeCosmos(rig.Clock) { LoseAnswerOfCreate = 7 };
        var target = new CosmosDocuments(back, rig.Clock);

        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, target));

        Assert.Equal(rig.Cosmos.Documents.Count(), back.Creates);
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare, rig.Postgres.Documents, target));
    }

    [Fact]
    public async Task A_restart_of_PostgreSQL_does_not_stop_the_copy()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        var target = new InterruptedTarget(rig.Postgres.Documents, atInsert: 10, rig.Postgres.EndConnectionsAsync);

        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, to: target));
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_document_somebody_else_writes_during_the_copy_stops_it_and_stays(bool toPostgres)
    {
        await using var rig = await Rig.CreateAsync();
        rig.Cosmos.Put(Recipe(Ann, "a", "Theirs"));
        var back = new FakeCosmos(rig.Clock);
        if (toPostgres)
        {
            var target = new InterruptedTarget(rig.Postgres.Documents, 1, () => rig.Postgres.RunAsync(
                "INSERT INTO recipevault.documents (partition, id, doc_type, body, version, updated_at) VALUES ($1, 'a', 'recipe', '{}', 'x', now())", Ann));
            Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy, to: target));
            Assert.Equal("{}", await rig.Postgres.BodyAsync(Ann, "a"));
            return;
        }

        await rig.RunAsync(CopyCommandName.Copy);
        var cosmos = new InterruptedTarget(new CosmosDocuments(back, rig.Clock), 1, () =>
        {
            back.Put(Recipe(Ann, "a", "Newer"));
            return Task.CompletedTask;
        });
        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, cosmos));
        Assert.Equal("Newer", (string?)back.Find(Ann, "a")!["title"]);
    }
}
