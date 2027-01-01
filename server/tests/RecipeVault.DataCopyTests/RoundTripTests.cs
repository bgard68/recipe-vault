using System.Text.Json;
using System.Text.Json.Nodes;
using RecipeVault.DataCopy;
using RecipeVault.DataCopy.Commands;
using RecipeVault.DataCopy.CosmosDb;
using Xunit;

namespace RecipeVault.DataCopyTests;

/// <summary>There and back, checked against the documents themselves and not with the tool's own comparison alone.</summary>
[Collection(PostgresCollection.Name)]
public sealed class RoundTripTests
{
    private static readonly string[] SystemFields = ["_rid", "_self", "_etag", "_attachments", "_ts"];

    [Fact]
    public async Task Everything_goes_to_PostgreSQL_and_back_and_to_PostgreSQL_again()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        var source = rig.Cosmos.Documents.Select(document => document.ToJsonString()).ToList();
        var back = new FakeCosmos(rig.Clock);
        var backDocuments = new CosmosDocuments(back, rig.Clock);
        var again = await rig.AnotherPostgresAsync();

        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy));
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare));
        var stored = await rig.Postgres.EverythingAsync();
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, backDocuments));
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare, rig.Postgres.Documents, backDocuments));
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, backDocuments, again.Documents));
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare, backDocuments, again.Documents));

        Assert.Equal(DocumentKind.All.Count, await rig.Postgres.ValueAsync<long>("SELECT count(DISTINCT doc_type) FROM recipevault.documents"));
        Assert.Equal(ByKey(rig.Cosmos), ByKey(back));
        const string Texts = "SELECT string_agg(partition || id || doc_type || sort_key || body || coalesce(encode(data, 'hex'), ''), chr(10) ORDER BY partition, id) FROM recipevault.documents";
        Assert.Equal(await rig.Postgres.ValueAsync<string>(Texts), await again.ValueAsync<string>(Texts));

        // Neither source was touched.
        Assert.Equal(source, rig.Cosmos.Documents.Select(document => document.ToJsonString()));
        Assert.Equal(0, rig.Cosmos.Creates);
        Assert.Equal(stored, await rig.Postgres.EverythingAsync());
    }

    [Fact]
    public async Task The_etag_becomes_the_version_and_the_ttl_the_end()
    {
        await using var rig = await Rig.CreateAsync();
        var etag = rig.Cosmos.Put(MadeUpData.Recipe(MadeUpData.Ann, MadeUpData.Pancakes, "Pancakes", updatedAt: "2026-12-24T18:00:00.000Z"));
        var record = MadeUpData.KeyRecord(MadeUpData.Ann, "1");
        rig.Cosmos.Put(record, age: TimeSpan.FromHours(3));

        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy));

        Assert.Equal(1, await rig.Postgres.ValueAsync<long>(
            "SELECT count(*) FROM recipevault.documents WHERE id = $1 AND version = $2 AND sort_key = '2026-12-24T18:00:00.000Z' AND expires_at IS NULL AND data IS NULL",
            MadeUpData.Pancakes, etag));
        Assert.Equal(
            (rig.Clock.GetUtcNow() + TimeSpan.FromHours(21)).UtcDateTime,
            await rig.Postgres.ValueAsync<DateTime>("SELECT expires_at FROM recipevault.documents WHERE id = $1", (string)record["id"]!),
            TimeSpan.FromMinutes(1));
    }

    [Fact]
    public async Task Going_back_the_ttl_is_the_time_that_is_left_and_the_new_versions_are_reported()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        var back = new FakeCosmos(rig.Clock);
        await rig.RunAsync(CopyCommandName.Copy);
        rig.Clock.Advance(TimeSpan.FromDays(5));
        rig.Output.GetStringBuilder().Clear();

        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, new CosmosDocuments(back, rig.Clock)));

        // Deleted ten days before the start and copied back five days after it: 15 of its 30 days are left.
        var ttl = (int)back.Find(MadeUpData.Ann, MadeUpData.DeletedId + "-body")!["ttl"]!;
        Assert.InRange(ttl, TimeSpan.FromDays(15).TotalSeconds - 600, TimeSpan.FromDays(15).TotalSeconds);
        Assert.Null(back.Find(MadeUpData.Ann, MadeUpData.Pancakes)!["ttl"]);
        Assert.Contains("gave every document a new version (_etag)", rig.Output.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_large_text_and_the_largest_picture_Cosmos_DB_takes_arrive_whole()
    {
        await using var rig = await Rig.CreateAsync();
        var recipe = MadeUpData.Recipe(MadeUpData.Ann, MadeUpData.Pancakes, "Pancakes");
        recipe["notes"] = string.Concat(Enumerable.Repeat("\U0001F370\u0000\u00e9 ", 60_000));
        var jpeg = MadeUpData.Bytes(1_572_000, 7);
        rig.Cosmos.Put(recipe);
        rig.Cosmos.Put(MadeUpData.Photo(MadeUpData.Ann, MadeUpData.Pancakes, jpeg));
        var back = new FakeCosmos(rig.Clock);
        var backDocuments = new CosmosDocuments(back, rig.Clock);

        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Copy));
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare));
        var copiedBack = await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, backDocuments);
        Assert.True(copiedBack == ExitCode.Done, rig.Output.ToString());
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare, rig.Postgres.Documents, backDocuments));

        Assert.Equal(jpeg, await rig.Postgres.ValueAsync<byte[]>("SELECT data FROM recipevault.documents WHERE doc_type = 'photo'"));
        Assert.Equal((string?)recipe["notes"], (string?)JsonNode.Parse(await rig.Postgres.BodyAsync(MadeUpData.Ann, MadeUpData.Pancakes))!["notes"]);
        Assert.Equal(ByKey(rig.Cosmos), ByKey(back));
    }

    [Fact]
    public async Task A_picture_of_2_MB_is_compared_in_PostgreSQL_and_refused_for_Cosmos_DB_before_anything_is_written()
    {
        await using var rig = await Rig.CreateAsync();
        rig.Cosmos.Put(MadeUpData.Recipe(MadeUpData.Ann, "a-first", "Pancakes"));
        rig.Cosmos.Put(MadeUpData.Photo(MadeUpData.Ann, MadeUpData.Pancakes, [1, 2, 3]));
        await rig.RunAsync(CopyCommandName.Copy);
        var jpeg = MadeUpData.Bytes(2 * 1024 * 1024, 8);
        await rig.Postgres.RunAsync("UPDATE recipevault.documents SET data = $1 WHERE doc_type = 'photo'", jpeg);

        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare, rig.Postgres.Documents, rig.Postgres.Documents));
        var empty = new FakeCosmos(rig.Clock);
        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, new CosmosDocuments(empty, rig.Clock)));

        Assert.Empty(empty.Documents);
        Assert.Contains("user 1: photo, is larger than the 2 MB Cosmos DB takes: 1", rig.Output.ToString(), StringComparison.Ordinal);
    }

    /// <summary>Every document by partition and id, without what Cosmos DB adds and without the ttl, which is checked apart.</summary>
    private static SortedDictionary<string, string> ByKey(FakeCosmos cosmos)
    {
        var found = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var document in cosmos.Documents)
        {
            foreach (var name in SystemFields.Append("ttl"))
            {
                document.Remove(name);
            }

            var sorted = new JsonObject(document.OrderBy(field => field.Key, StringComparer.Ordinal).Select(field => KeyValuePair.Create(field.Key, field.Value?.DeepClone())));
            found.Add($"{document["userId"]}|{document["id"]}", sorted.ToJsonString(JsonSerializerOptions.Default));
        }

        return found;
    }
}
