using Azure.Identity;
using Npgsql;
using RecipeVault.DataCopy.Commands;
using RecipeVault.DataCopy.CosmosDb;
using RecipeVault.DataCopy.PostgreSql;
using RecipeVault.Infrastructure.Postgres;

namespace RecipeVault.DataCopy;

internal static class Program
{
    public static async Task<int> Main(string[] arguments)
    {
        var output = Console.Out;
        CommandLine line;
        NpgsqlDataSource connections;
        try
        {
            line = CommandLine.Parse(arguments, Environment.GetEnvironmentVariable);
            connections = Connect(PostgresSecret.Read(Environment.GetEnvironmentVariable, output));
        }
        catch (CopyException error)
        {
            await output.WriteLineAsync($"{error.Message}{Environment.NewLine}{Environment.NewLine}{CommandLine.Usage}");
            return (int)ExitCode.WrongUse;
        }

        // Only now: while the connection string is typed, Ctrl+C simply ends the program.
        using var stop = new CancellationTokenSource();
        Console.CancelKeyPress += (_, pressed) =>
        {
            // The first time it ends in good order. The second time at once, which does no harm either.
            pressed.Cancel = !stop.IsCancellationRequested;
            stop.Cancel();
        };

        await using (connections)
        {
            using var items = new CosmosSdkItems(line.CosmosEndpoint, line.CosmosDatabase, line.CosmosContainer, new DefaultAzureCredential());
            var clock = TimeProvider.System;
            var cosmos = new CosmosDocuments(items, clock);
            var postgres = new PostgresDocuments(connections, clock);
            var (source, target) = line.From == Database.Cosmos ? ((IDocumentSource)cosmos, (IDocumentTarget)postgres) : (postgres, cosmos);
            return (int)await Run.CommandAsync(line.Command, line.Resume, source, target, output, clock, stop.Token);
        }
    }

    /// <summary>With the app's own settings: on any other machine than this one it has to be encrypted and the certificate checked.</summary>
    private static NpgsqlDataSource Connect(string connectionString)
    {
        try
        {
            return PostgresConnections.Create(new PostgresOptions { ConnectionString = connectionString });
        }
        catch (InvalidOperationException error)
        {
            // Not swallowed: these are the app's own fixed texts, which say what is wrong with the string and never quote it.
            throw new CopyException(error.Message);
        }
    }
}
