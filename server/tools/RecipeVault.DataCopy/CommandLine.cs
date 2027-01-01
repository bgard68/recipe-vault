using RecipeVault.Infrastructure.Cosmos;

namespace RecipeVault.DataCopy;

internal enum CopyCommandName
{
    Plan,
    Copy,
    Compare,
}

internal enum Database
{
    Cosmos,
    Postgres,
}

/// <summary>
/// What the command line asks for. It never holds a secret: there is no argument for the PostgreSQL connection
/// (<see cref="PostgresSecret"/>), and Cosmos DB has no key. An argument that is wrong is named by its place
/// and not repeated, in case somebody pasted a password after all.
/// </summary>
internal sealed record CommandLine(
    CopyCommandName Command, Database From, Database To, Uri CosmosEndpoint, string CosmosDatabase, string CosmosContainer, bool Resume)
{
    public const string EndpointVariable = "RECIPEVAULT_COPY_COSMOS_ENDPOINT";

    public const string Usage =
        $"""
        RecipeVault.DataCopy <plan|copy|compare> --from <cosmos|postgres> --to <cosmos|postgres>
            [--cosmos-endpoint <https address>]  or the variable {EndpointVariable}
            [--cosmos-database <name>]           the app's own by default
            [--cosmos-container <name>]          the app's own by default
            [--resume]                           for copy: go on with a copy that was stopped

        plan     counts what is in the source, and writes nothing
        copy     copies everything to an empty target
        compare  reads both and ends with 1 if anything differs

        PostgreSQL's connection string is asked for, or taken from the variable {PostgresSecret.Variable}.
        Exit codes: 0 done, 1 different, 2 wrong use, 3 failed, 4 stopped.
        """;

    /// <exception cref="CopyException">It cannot be understood.</exception>
    public static CommandLine Parse(IReadOnlyList<string> arguments, Func<string, string?> variable)
    {
        if (arguments.Count == 0 || Named<CopyCommandName>(arguments[0]) is not { } command)
        {
            throw new CopyException("The first argument has to be plan, copy or compare.");
        }

        var defaults = new CosmosOptions();
        var (from, to) = ((Database?)null, (Database?)null);
        var endpoint = variable(EndpointVariable);
        var (database, container, resume) = (defaults.EffectiveDatabaseId, defaults.EffectiveContainerId, false);
        for (var i = 1; i < arguments.Count; i++)
        {
            switch (arguments[i])
            {
                case "--from":
                    from = Named<Database>(ValueOf(ref i));
                    break;
                case "--to":
                    to = Named<Database>(ValueOf(ref i));
                    break;
                case "--cosmos-endpoint":
                    endpoint = ValueOf(ref i);
                    break;
                case "--cosmos-database":
                    database = ValueOf(ref i);
                    break;
                case "--cosmos-container":
                    container = ValueOf(ref i);
                    break;
                case "--resume":
                    resume = true;
                    break;
                default:
                    throw new CopyException($"Argument {i + 1} is not one this tool has.");
            }
        }

        if (from is not { } source || to is not { } target || source == target)
        {
            throw new CopyException("Name both databases: --from cosmos --to postgres, or --from postgres --to cosmos.");
        }

        if (resume && command != CopyCommandName.Copy)
        {
            throw new CopyException("--resume is only for copy.");
        }

        return new CommandLine(command, source, target, EndpointOf(endpoint), database, container, resume);

        string ValueOf(ref int index) =>
            ++index < arguments.Count ? arguments[index] : throw new CopyException($"Argument {index} needs a value after it.");
    }

    private static Uri EndpointOf(string? text) =>
        Uri.TryCreate(text?.Trim(), UriKind.Absolute, out var endpoint) && endpoint.Scheme == Uri.UriSchemeHttps && endpoint.UserInfo.Length == 0
            ? endpoint
            : throw new CopyException($"Cosmos DB's address is missing or not an https address: --cosmos-endpoint, or {EndpointVariable}.");

    /// <summary>By name, not with Enum.TryParse, which also takes "1".</summary>
    private static T? Named<T>(string text)
        where T : struct, Enum =>
        Enum.GetValues<T>().Where(value => string.Equals(value.ToString(), text, StringComparison.OrdinalIgnoreCase)).Cast<T?>().FirstOrDefault();
}
