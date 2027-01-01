using Azure.Identity;
using Npgsql;

namespace RecipeVault.DataCopy.Commands;

internal enum ExitCode
{
    Done = 0,
    Different = 1,
    WrongUse = 2,
    Failed = 3,
    Stopped = 4,
}

/// <summary>Runs one command, and turns whatever ends it into an exit code and a line that gives nothing away.</summary>
internal static class Run
{
    public static async Task<ExitCode> CommandAsync(
        CopyCommandName command,
        bool resume,
        IDocumentSource source,
        IDocumentTarget target,
        TextWriter output,
        TimeProvider clock,
        CancellationToken cancellationToken)
    {
        try
        {
            await output.WriteLineAsync($"{command.ToString().ToLowerInvariant()}: from {source.Name} to {target.Name}");
            return command switch
            {
                CopyCommandName.Plan => await new PlanCommand(source, target, output, clock).RunAsync(cancellationToken),
                CopyCommandName.Copy => await new CopyCommand(source, target, resume, output, clock).RunAsync(cancellationToken),
                CopyCommandName.Compare => await new CompareCommand(source, target, output, clock).RunAsync(cancellationToken),
                _ => throw new ArgumentOutOfRangeException(nameof(command)),
            };
        }
        catch (CopyException error)
        {
            await output.WriteLineAsync($"STOPPED: {error.Message}");
            return ExitCode.Failed;
        }
        catch (Exception) when (cancellationToken.IsCancellationRequested)
        {
            // Asked for with Ctrl+C. The drivers report that in several ways, and none of them is an error.
            await output.WriteLineAsync(command == CopyCommandName.Copy
                ? "Stopped on request. What was written stays; run copy again with --resume."
                : "Stopped on request.");
            return ExitCode.Stopped;
        }
#pragma warning disable CA1031 // The last place an error can reach before .NET prints it whole, with recipe text or an address in it.
        catch (Exception error)
#pragma warning restore CA1031
        {
            await output.WriteLineAsync($"STOPPED: {Describe(error)}");
            return ExitCode.Failed;
        }
    }

    /// <summary>The type and code only: an error's own text can quote a document or a connection.</summary>
    public static string Describe(Exception error) => error switch
    {
        PostgresException postgres => $"PostgreSQL answered SQLSTATE {postgres.SqlState}.",
        NpgsqlException => $"PostgreSQL could not be reached ({error.InnerException?.GetType().Name ?? error.GetType().Name}).",
        AuthenticationFailedException => "No sign-in for Azure was found. Run az login with the account that has access.",
        _ => $"Unexpected error ({error.GetType().Name}).",
    };
}
