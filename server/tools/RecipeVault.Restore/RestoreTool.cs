using System.Globalization;
using System.Net.Sockets;
using Npgsql;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.Postgres.Backup;

namespace RecipeVault.Restore;

/// <summary>
/// The commands. What they print holds no path, key or stored text, but for the names of the files that
/// <see cref="FolderTidy"/> deletes, and the server and database that a restore goes into; a failure is told in a
/// fixed text or as a type and code.
/// </summary>
/// <param name="output">For the public key alone, so that it can be piped; everything else goes to <paramref name="messages"/>.</param>
/// <param name="ask">Asks for a secret without showing it.</param>
/// <param name="answer">As for <see cref="FolderTidy"/>.</param>
internal sealed class RestoreTool(
    TextWriter output, TextWriter messages, Func<string, string> ask, Func<string, string?> answer, TimeProvider? clock = null)
{
    public const int Done = 0;
    public const int Failed = 1;
    public const int WrongUse = 2;

    /// <summary>For one answer of the database. The app gives up sooner, but here nobody else is waiting.</summary>
    private const int CommandTimeoutSeconds = 600;

    public async Task<int> RunAsync(string[] args, CancellationToken cancellationToken)
    {
        if (ToolArguments.Parse(args) is not { } arguments)
        {
            await messages.WriteLineAsync(ToolArguments.Usage);
            return WrongUse;
        }

        try
        {
            await (arguments.Command switch
            {
                ToolArguments.NewKey => NewKeyAsync(arguments, cancellationToken),
                ToolArguments.Check => CheckAsync(arguments, cancellationToken),
                ToolArguments.Tidy => new FolderTidy(messages, answer, clock ?? TimeProvider.System).RunAsync(
                    arguments.Required(ToolArguments.Folder), arguments.Optional(ToolArguments.Days), cancellationToken),
                _ => RestoreAsync(arguments, cancellationToken),
            });
            return Done;
        }
        catch (Exception error) when (Explain(error) is { } text)
        {
            // Not swallowed: it is what the tool was asked to do that failed, and this is how it says so.
            await messages.WriteLineAsync(text);
            return Failed;
        }
    }

    /// <summary>
    /// Null for an error that is a bug in the tool, which is then shown whole. Only a restore talks to a database, and
    /// its errors get here only from before the commit, so for those "nothing was restored" is true.
    /// </summary>
    private static string? Explain(Exception error) => error switch
    {
        BackupException { Problem: BackupProblem.MayBeDone } =>
            error.Message + " Run the same restore again: if it says that the database holds documents, it was done.",
        ToolException or BackupException => error.Message,
        OperationCanceledException => "Stopped. Nothing was restored.",
        PostgresException { SqlState: PostgresErrorCodes.UndefinedTable or PostgresErrorCodes.InvalidSchemaName } =>
            "The database has not been set up. Run schema.sql and then app-role.sql on it (Infrastructure/Postgres/Sql). Nothing was restored.",
        PostgresException { SqlState: PostgresErrorCodes.DiskFull } => "The database is full. Nothing was restored.",
        PostgresException postgres => $"The database refused: SQLSTATE {postgres.SqlState}. Nothing was restored.",
        NpgsqlException or TimeoutException or SocketException or IOException { InnerException: SocketException } =>
            $"The database cannot be reached, or the connection was lost ({error.GetType().Name}, {error.InnerException?.GetType().Name ?? "no cause given"}). Nothing was restored.",
        IOException or UnauthorizedAccessException =>
            $"A file cannot be read or written ({error.GetType().Name}). A new key is never written over an existing file.",
        _ => null,
    };

    private async Task NewKeyAsync(ToolArguments arguments, CancellationToken cancellationToken)
    {
        // Before anybody thinks of a passphrase. It is not made here: with a slip in the name, the key would be
        // somewhere its owner does not know of.
        if (!Directory.Exists(Path.GetDirectoryName(Path.GetFullPath(arguments.Required(ToolArguments.Out)))))
        {
            throw new ToolException("The folder for the new key file is not there. Make it first. No key was made.");
        }

        var passphrase = await PassphraseAsync(arguments, cancellationToken);
        if (arguments.Optional(ToolArguments.PassphraseFile) is null && ask("The same passphrase again") != passphrase)
        {
            throw new ToolException("The two passphrases are not the same. No key was made.");
        }

        var publicKey = await KeyFile.CreateAsync(arguments.Required(ToolArguments.Out), passphrase, cancellationToken);
        await messages.WriteLineAsync(
            "The private key is stored. Keep a second copy of the file, and the passphrase, in two other places:\n"
            + "without both, no backup can be opened by anybody. Never put either on the server.\n"
            + "This is the public key, for Backup__PublicKey in the app settings:");
        await output.WriteLineAsync(publicKey);
    }

    private async Task CheckAsync(ToolArguments arguments, CancellationToken cancellationToken)
    {
        await using var backup = await OpenAsync(arguments, cancellationToken);
        await backup.ReadAsync(Stream.Null, cancellationToken);
        await messages.WriteLineAsync("The backup is whole and unchanged.");
    }

    private async Task RestoreAsync(ToolArguments arguments, CancellationToken cancellationToken)
    {
        await using var backup = await OpenAsync(arguments, cancellationToken);
        var settings = Settings(
            await SecretAsync(arguments, ToolArguments.ConnectionFile, "Connection string of the empty database", cancellationToken));
        await backup.ReadAsync(Stream.Null, cancellationToken);
        await messages.WriteLineAsync(
            $"The backup is whole and unchanged. It would go into:\n  server:   {ConsoleText.Plain(settings.Host!)}\n  database: {ConsoleText.Plain(settings.Database!)}");
        if (!ConsoleText.IsYes(answer("Restore into this database? Type yes:")))
        {
            throw new ToolException("The answer was not yes. Nothing was restored.");
        }

        await using var target = NpgsqlDataSource.Create(settings);
        var stored = await BackupRestore.RunAsync(backup, target, cancellationToken);
        await messages.WriteLineAsync("Restored, and compared with the backup: every document is there, unchanged.");
        if (stored != TableSummary.Of(backup.Header))
        {
            await messages.WriteLineAsync(
                "Warning: this server works out another fingerprint for the same documents than the one the backup was made on. Nothing is missing: every byte was compared.");
        }

        await LookAgainAsync(target, stored);
    }

    /// <summary>After the commit, so whatever goes wrong here, the restore is done.</summary>
    private async Task LookAgainAsync(NpgsqlDataSource target, TableSummary stored)
    {
        try
        {
            if (!await BackupRestore.HoldsAsync(target, stored, CancellationToken.None))
            {
                await messages.WriteLineAsync("Warning: something else has changed the database since. Is the app already using it?");
            }
        }
        catch (Exception error) when (error is NpgsqlException or TimeoutException or SocketException or IOException)
        {
            // Told, and no failure: all was compared before the commit, and this was only to see whether somebody
            // else is writing there.
            await messages.WriteLineAsync($"Warning: the database could not be asked once more afterwards ({error.GetType().Name}). The restore is done.");
        }
    }

    /// <summary>Opens it and says what it is, before anything else is asked.</summary>
    private async Task<BackupFile> OpenAsync(ToolArguments arguments, CancellationToken cancellationToken)
    {
        using var key = await KeyFile.OpenAsync(
            arguments.Required(ToolArguments.Key), await PassphraseAsync(arguments, cancellationToken), cancellationToken);
        var backup = await BackupFile.OpenAsync(arguments.Required(ToolArguments.File), key, cancellationToken);
        var header = backup.Header;
        await messages.WriteLineAsync(string.Create(
            CultureInfo.InvariantCulture,
            $"Backup of {header.CreatedAt.UtcDateTime:yyyy-MM-dd HH:mm} UTC: {header.Documents} documents, {header.Bytes / 1e6:F1} MB."));
        return backup;
    }

    private Task<string> PassphraseAsync(ToolArguments arguments, CancellationToken cancellationToken) =>
        SecretAsync(arguments, ToolArguments.PassphraseFile, "Passphrase of the private key", cancellationToken);

    private async Task<string> SecretAsync(ToolArguments arguments, string fileOption, string question, CancellationToken cancellationToken) =>
        arguments.Optional(fileOption) is { } file
            ? (await File.ReadAllTextAsync(file, cancellationToken)).TrimEnd('\r', '\n')
            : ask(question);

    private static NpgsqlConnectionStringBuilder Settings(string connectionString)
    {
        try
        {
            var settings = PostgresConnections.Settings(new PostgresOptions { ConnectionString = connectionString });
            settings.CommandTimeout = CommandTimeoutSeconds;
            return settings;
        }
        catch (InvalidOperationException error)
        {
            // Its texts are fixed and never repeat the connection string (PostgresConnectionCheck).
            throw new ToolException(error.Message);
        }
    }
}
