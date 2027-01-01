using RecipeVault.DataCopy;
using RecipeVault.DataCopy.Commands;
using Xunit;
using static RecipeVault.DataCopyTests.MadeUpData;

namespace RecipeVault.DataCopyTests;

/// <summary>One thing wrong each time, and the comparison has to say which.</summary>
[Collection(PostgresCollection.Name)]
public sealed class CompareTests
{
    private const string Set = "UPDATE recipevault.documents SET ";

    [Theory]
    [InlineData("recipe, other content: 1", Set + "body = replace(body, 'Mix.', 'Mix!') WHERE id = 'recipe-pancakes'")]
    [InlineData("recipe, other content: 1", Set + "body = replace(body, '[1,2.5,null', '[1,2.5000001,null') WHERE id = 'recipe-pancakes'")]
    [InlineData("recipe, other content: 1", Set + "body = replace(body, 'A\\u0000B', 'AB') WHERE id = 'recipe-pancakes'")]
    [InlineData("recipe, missing in the target: 1", "DELETE FROM recipevault.documents WHERE id = 'recipe-pancakes'")]
    [InlineData("recipe, only in the target: 1", "INSERT INTO recipevault.documents SELECT partition, 'extra', doc_type, replace(body, '\"recipe-pancakes\"', '\"extra\"'), data, sort_key, version, updated_at, expires_at FROM recipevault.documents WHERE id = 'recipe-pancakes'")]
    [InlineData("recipe, cannot be read in the target: 1", Set + "body = left(body, 100) WHERE id = 'recipe-pancakes'")]
    [InlineData("recipe, cannot be read in the target: 1", Set + "sort_key = '' WHERE id = 'recipe-pancakes'")]
    [InlineData("recipe, cannot be read in the target: 1", Set + "body = replace(body, '\"ann-4f1c\"', '\"bob-77aa\"') WHERE id = 'recipe-pancakes'")]
    [InlineData("recipe, other version: 1", Set + "version = '\"x\"' WHERE id = 'recipe-pancakes'")]
    [InlineData("recipe, ends at another time: 1", Set + "expires_at = '2027-06-01' WHERE id = 'recipe-pancakes'")]
    [InlineData("photo, other picture: 1", Set + "data = set_byte(data, 39999, (get_byte(data, 39999) + 1) % 256) WHERE doc_type = 'photo'")]
    [InlineData("photo, cannot be read in the target: 1", Set + "data = NULL WHERE doc_type = 'photo'")]
    [InlineData("idempotency, ends at another time: 1", Set + "expires_at = expires_at + interval '1 second' WHERE doc_type = 'idempotency'")]
    [InlineData("deleted-recipe, ends at another time: 1", Set + "expires_at = NULL WHERE doc_type = 'deleted-recipe'")]
    public async Task A_document_that_differs_is_found_and_named_by_its_kind(string expected, string damage)
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        await rig.RunAsync(CopyCommandName.Copy);
        Assert.Equal(1, await rig.Postgres.RunAsync(damage));

        Assert.Equal(ExitCode.Different, await rig.RunAsync(CopyCommandName.Compare));

        Assert.Contains($"user 1: {expected}", rig.Output.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_change_in_the_source_after_the_copy_is_found()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        await rig.RunAsync(CopyCommandName.Copy);
        rig.Cosmos.Put(Recipe(Ann, Pancakes, "Saved late"));
        rig.Cosmos.Put(Recipe("zoe", "new", "A new user's first"));

        Assert.Equal(ExitCode.Different, await rig.RunAsync(CopyCommandName.Compare));

        Assert.Contains("user 1: recipe, other content: 1", rig.Output.ToString(), StringComparison.Ordinal);
        Assert.Contains("user 3: recipe, missing in the target: 1", rig.Output.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Going_back_everything_but_the_version_is_compared()
    {
        await using var rig = await Rig.CreateAsync(filled: true);
        await rig.RunAsync(CopyCommandName.Copy);
        await rig.Postgres.RunAsync(Set + "version = '\"x\"'");
        Assert.Equal(ExitCode.Done, await rig.RunAsync(CopyCommandName.Compare, rig.Postgres.Documents, rig.CosmosDocuments));
        Assert.Contains("Not compared: the versions", rig.Output.ToString(), StringComparison.Ordinal);

        // Three minutes is more than a slow call and a clock that is a little wrong.
        await rig.Postgres.RunAsync(Set + "expires_at = expires_at + interval '3 minutes' WHERE doc_type = 'deleted-restored'");
        Assert.Equal(ExitCode.Different, await rig.RunAsync(CopyCommandName.Compare, rig.Postgres.Documents, rig.CosmosDocuments));
        Assert.Contains("user 1: deleted-restored, ends at another time: 1", rig.Output.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("2.50", "2.5")]
    [InlineData("1000", "1e3")]
    [InlineData("1.0E+2", "100")]
    [InlineData("-0.0", "0")]
    [InlineData("-120e-1", "-12")]
    public void The_same_number_written_in_two_ways_is_the_same(string one, string other) =>
        Assert.Equal(CanonicalJson.Number(one), CanonicalJson.Number(other));

    [Theory]
    [InlineData("1", "-1")]
    [InlineData("10", "1")]
    [InlineData("0.1", "0.10000000000000001")]
    [InlineData("9007199254740993", "9007199254740992")]
    public void Two_numbers_are_told_apart_even_when_a_double_cannot(string one, string other) =>
        Assert.NotEqual(CanonicalJson.Number(one), CanonicalJson.Number(other));

    [Fact]
    public void The_agreed_form_ignores_order_of_names_and_escapes_and_nothing_else()
    {
        static byte[] Form(string json) => CanonicalJson.Of(json).ToArray();

        Assert.Equal(Form("""{"a":"\u00e9","b":[1,2]}"""), Form("""{ "b": [1.0, 2], "a": "é" }"""));
        Assert.NotEqual(Form("""{"b":[1,2]}"""), Form("""{"b":[2,1]}"""));
        Assert.NotEqual(Form("""{"a":null}"""), Form("{}"));
        Assert.NotEqual(Form("""{"a":"1"}"""), Form("""{"a":1}"""));
    }
}
