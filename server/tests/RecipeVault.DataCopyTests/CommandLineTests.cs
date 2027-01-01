using RecipeVault.DataCopy;
using Xunit;

namespace RecipeVault.DataCopyTests;

public sealed class CommandLineTests
{
    private static readonly string[] Right =
        ["copy", "--from", "cosmos", "--to", "postgres", "--cosmos-endpoint", "https://made-up.example/", "--resume"];

    [Fact]
    public void Names_both_databases_and_takes_the_apps_own_names_by_default()
    {
        var line = CommandLine.Parse(Right, _ => null);

        Assert.Equal(
            new CommandLine(CopyCommandName.Copy, Database.Cosmos, Database.Postgres, new Uri("https://made-up.example/"), "RecipeVaultDb", "Recipes", Resume: true),
            line);
    }

    [Fact]
    public void Takes_the_address_from_the_environment()
    {
        var line = CommandLine.Parse(
            ["plan", "--from", "postgres", "--to", "cosmos", "--cosmos-container", "Back"],
            name => name == CommandLine.EndpointVariable ? "https://made-up.example/" : null);

        Assert.Equal((Database.Postgres, Database.Cosmos, "Back"), (line.From, line.To, line.CosmosContainer));
    }

    [Theory]
    [InlineData]
    [InlineData("erase", "--from", "cosmos", "--to", "postgres")]
    [InlineData("1", "--from", "cosmos", "--to", "postgres")]
    [InlineData("copy")]
    [InlineData("copy", "--from", "cosmos")]
    [InlineData("copy", "--to", "postgres")]
    [InlineData("copy", "--from", "cosmos", "--to", "cosmos")]
    [InlineData("copy", "--from", "cosmos", "--to")]
    [InlineData("compare", "--from", "cosmos", "--to", "postgres", "--resume")]
    public void Refuses_what_does_not_name_a_command_and_two_databases(params string[] arguments) =>
        Assert.Throws<CopyException>(() => CommandLine.Parse(arguments, _ => "https://made-up.example/"));

    [Theory]
    [InlineData(null)]
    [InlineData("http://made-up.example/")]
    [InlineData("https://somebody:secret@made-up.example/")]
    [InlineData("AccountEndpoint=https://made-up.example/;AccountKey=secret")]
    public void Refuses_an_address_that_is_not_plain_https_and_does_not_repeat_it(string? endpoint)
    {
        var error = Assert.Throws<CopyException>(() => CommandLine.Parse(["plan", "--from", "cosmos", "--to", "postgres"], _ => endpoint));

        Assert.DoesNotContain("made-up", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Has_no_argument_for_a_password_and_does_not_repeat_one()
    {
        var error = Assert.Throws<CopyException>(() => CommandLine.Parse([.. Right, "Host=made-up;Password=secret"], _ => null));

        Assert.Equal("Argument 9 is not one this tool has.", error.Message);
    }

    [Fact]
    public void Takes_the_connection_from_the_environment_and_prints_nothing()
    {
        var output = new StringWriter();

        Assert.Equal("made up", PostgresSecret.Read(name => name == PostgresSecret.Variable ? "made up" : null, output));
        Assert.Empty(output.ToString());
    }
}
