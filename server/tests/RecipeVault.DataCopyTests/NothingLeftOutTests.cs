using System.Reflection;
using System.Text.Json.Nodes;
using RecipeVault.Application.Publishing;
using RecipeVault.DataCopy;
using RecipeVault.DataCopy.Commands;
using RecipeVault.DataCopy.CosmosDb;
using RecipeVault.Infrastructure;
using Xunit;
using static RecipeVault.DataCopyTests.MadeUpData;

namespace RecipeVault.DataCopyTests;

/// <summary>What cannot be copied stops the run while the target is still empty; what has ended is counted.</summary>
[Collection(PostgresCollection.Name)]
public sealed class NothingLeftOutTests
{
    [Theory]
    [InlineData("\"pantry\"", "(pantry)")]
    [InlineData("\"publication-turn\"", "(publication-turn)")]
    [InlineData("\"recipe\"", "(recipe)")]
    [InlineData("\"Ann's own words\"", "")]
    [InlineData("null", "")]
    public async Task An_unknown_kind_in_Cosmos_DB_stops_plan_and_copy(string docType, string shown)
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        var unknown = Recipe("zoe", "x", "Pancakes");
        unknown["docType"] = JsonNode.Parse(docType);
        rig.Cosmos.Put(unknown);

        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Plan));
        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy));

        Assert.Equal(0, await rig.Postgres.CountAsync());
        Assert.Contains($"of a kind this tool does not know{(shown.Length > 0 ? " " + shown : "")}.", rig.Output.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("own words", rig.Output.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_unknown_kind_in_PostgreSQL_stops_the_way_back_also_the_turn_of_the_publications()
    {
        await using var rig = await Rig.CreateAsync();
        await rig.Postgres.RunAsync(
            "INSERT INTO recipevault.documents (partition, id, doc_type, body, version, updated_at) VALUES ($1, 'publication-turn', 'publication-turn', '{}', 'x', now())",
            Publication.Partition);

        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, rig.CosmosDocuments));
        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Compare, rig.Postgres.Documents, rig.CosmosDocuments));

        Assert.Equal(0, rig.Cosmos.Creates);
    }

    [Fact]
    public async Task A_document_without_a_partition_stops_the_run()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        var lost = Recipe(Ann, "x", "Pancakes");
        lost.Remove("userId");
        rig.Cosmos.Put(lost);

        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy));
        Assert.Equal(0, await rig.Postgres.CountAsync());
    }

    [Fact]
    public async Task Damage_in_the_source_stops_the_copy_before_it_writes()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        var photo = Photo(Bob, "bobs-01", [1]);
        photo["data"] = "no base64!";
        rig.Cosmos.Put(photo);

        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy));

        Assert.Equal(0, await rig.Postgres.CountAsync());
        Assert.Contains("user 2: photo, cannot be read: 1", rig.Output.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_page_that_comes_back_incomplete_is_noticed()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        rig.Cosmos.LosesADocument = true;

        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy));

        Assert.Equal(0, await rig.Postgres.CountAsync());
        Assert.Contains("did not return as many documents", rig.Output.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task What_has_ended_in_PostgreSQL_is_counted_and_not_copied()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        await rig.RunAsync(CopyCommandName.Copy);
        rig.Clock.Advance(TimeSpan.FromHours(22));
        var back = new FakeCosmos(rig.Clock);
        var target = new CosmosDocuments(back, rig.Clock);

        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, target));
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare, rig.Postgres.Documents, target));

        // The key of 24 hours that was 3 hours old, and the pending link. The marker that was 1 hour old has an hour left.
        Assert.Contains("2 already ended.", rig.Output.ToString(), StringComparison.Ordinal);
        Assert.Equal(await rig.Postgres.CountAsync() - 2, back.Creates);
        Assert.NotNull(back.Find(Ann, RestoredId));
    }

    [Fact]
    public async Task What_ends_between_the_copy_and_the_comparison_is_no_difference()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        await rig.RunAsync(CopyCommandName.Copy);

        rig.Clock.Advance(TimeSpan.FromHours(1));

        Assert.Null(rig.Cosmos.Find("share:" + PendingLink, "share-lookup"));
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare));
    }

    [Fact]
    public async Task What_ends_during_the_copy_does_not_stop_it()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        var target = new InterruptedTarget(rig.Postgres.Documents, atInsert: 3, () =>
        {
            rig.Clock.Advance(TimeSpan.FromHours(1));
            return Task.CompletedTask;
        });

        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, to: target));
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare));
    }

    [Theory]
    [InlineData("""{ "partitionKey": { "paths": ["/userId"] } }""")]
    [InlineData("""{ "partitionKey": { "paths": ["/userId"] }, "defaultTtl": 3600 }""")]
    [InlineData("""{ "partitionKey": { "paths": ["/id"] }, "defaultTtl": -1 }""")]
    public async Task A_container_that_is_not_set_up_as_the_apps_is_refused(string settings)
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        rig.Cosmos.Settings = settings;

        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Plan));
    }

    [Fact]
    public async Task A_database_without_the_table_is_refused()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        await using var bare = await TestDatabase.CreateAsync(rig.Clock, withTable: false);

        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy, to: bare.Documents));
        Assert.Contains("does not have the app's table", rig.Output.ToString(), StringComparison.Ordinal);
    }

    /// <summary>Fails when the app gets a kind that DocumentKind.All lacks, and when one is only misspelled there.</summary>
    [Fact]
    public void Every_kind_the_app_names_is_known_here()
    {
        var named = typeof(DependencyInjection).Assembly.GetTypes()
            .SelectMany(type => type.GetFields(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)
                .Where(field => field is { IsLiteral: true } && field.FieldType == typeof(string)
                    && (field.Name.EndsWith("DocType", StringComparison.Ordinal) || type.Name is "DeletedDocTypes" or "DocumentTypes")))
            .Select(field => (string)field.GetRawConstantValue()!)
            .Distinct()
            .Order(StringComparer.Ordinal);

        Assert.Equal(named, DocumentKind.All.Select(kind => kind.Name).Order(StringComparer.Ordinal));
    }
}
