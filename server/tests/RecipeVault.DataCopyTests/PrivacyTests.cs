using System.Text.Json;
using System.Text.Json.Nodes;
using Npgsql;
using RecipeVault.DataCopy;
using RecipeVault.DataCopy.Commands;
using RecipeVault.DataCopy.CosmosDb;
using Xunit;
using static RecipeVault.DataCopyTests.MadeUpData;

namespace RecipeVault.DataCopyTests;

/// <summary>Whatever happens, the output says kinds and counts, and nothing that is in a document or a connection.</summary>
[Collection(PostgresCollection.Name)]
public sealed class PrivacyTests
{
    [Fact]
    public async Task No_text_of_any_document_is_in_the_output_of_any_run()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        var texts = rig.Cosmos.Documents.SelectMany(Texts).ToHashSet(StringComparer.Ordinal);
        var back = new CosmosDocuments(new FakeCosmos(rig.Clock), rig.Clock);

        await rig.RunAsync(CopyCommandName.Plan);
        await rig.RunAsync(CopyCommandName.Copy);
        await rig.RunAsync(CopyCommandName.Copy);
        await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, back);
        await rig.RunAsync(CopyCommandName.Compare, rig.Postgres.Documents, back);
        await rig.Postgres.RunAsync("UPDATE recipevault.documents SET body = left(body, 300), version = 'x'");
        Assert.Equal(ExitCode.Different, await rig.RunAsync(CopyCommandName.Compare));
        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy, resume: true));
        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy, rig.Postgres.Documents, new CosmosDocuments(new FakeCosmos(rig.Clock), rig.Clock)));

        var output = rig.Output.ToString();
        Assert.Contains("user 1", output, StringComparison.Ordinal);
        Assert.True(texts.Count > 100);
        Assert.All(texts, text => Assert.DoesNotContain(text, output, StringComparison.Ordinal));
    }

    [Fact]
    public async Task An_unexpected_error_shows_its_type_and_not_its_text()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        var target = new InterruptedTarget(rig.Postgres.Documents, 1, () => throw new ArgumentException("Ann's secret pancakes"));

        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy, to: target));

        Assert.Contains("Unexpected error (ArgumentException).", rig.Output.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("pancakes", rig.Output.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_error_of_PostgreSQL_shows_its_code_and_not_the_row()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        await rig.Postgres.RunAsync("ALTER TABLE recipevault.documents ADD CONSTRAINT no_ann CHECK (partition <> 'ann-4f1c')");

        Assert.Equal(ExitCode.Failed, await rig.RunAsync(CopyCommandName.Copy));

        Assert.Contains($"SQLSTATE {PostgresErrorCodes.CheckViolation}", rig.Output.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(Ann, rig.Output.ToString(), StringComparison.Ordinal);
    }

    /// <summary>Every text in the document that is not the app's own word, or too short to mean anything.</summary>
    private static IEnumerable<string> Texts(JsonObject document)
    {
        document.Remove("docType");
        return Inside(document);

        static IEnumerable<string> Inside(JsonNode? node) => node switch
        {
            JsonObject fields => fields.SelectMany(field => Inside(field.Value)),
            JsonArray rows => rows.SelectMany(Inside),
            JsonValue value when value.GetValueKind() == JsonValueKind.String && value.GetValue<string>() is { Length: > 4 } text
                && DocumentKind.All.All(kind => kind.Name != text) => [text],
            _ => [],
        };
    }
}
