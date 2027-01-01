namespace RecipeVault.Restore;

/// <summary>The tool cannot go on. The message is a fixed text, so it repeats nothing that was typed.</summary>
internal sealed class ToolException(string message) : Exception(message);

/// <summary>
/// A command and its options. There is no option that takes a secret, because arguments end up in the
/// shell's history and in the list of processes; an option can only name a file that holds one.
/// </summary>
internal sealed class ToolArguments
{
    public const string NewKey = "new-key";
    public const string Check = "check";
    public const string Restore = "restore";
    public const string Tidy = "tidy";

    public const string Out = "--out";
    public const string File = "--file";
    public const string Key = "--key";
    public const string PassphraseFile = "--passphrase-file";
    public const string ConnectionFile = "--connection-file";
    public const string Folder = "--folder";
    public const string Days = "--days";

    public const string Usage =
        """
        RecipeVault.Restore new-key --out <new private key file> [--passphrase-file <file>]
            Makes a key pair. The private key goes into the file, locked with a passphrase, and the public key,
            for Backup:PublicKey in the app settings, is printed.
        RecipeVault.Restore check --file <backup> --key <private key file> [--passphrase-file <file>]
            Opens a backup and checks all of it. Writes nothing.
        RecipeVault.Restore restore --file <backup> --key <private key file> [--passphrase-file <file>]
                                    [--connection-file <file>]
            Checks a backup, shows which database it would go into, and after a yes puts it there, all of it or
            nothing. The database has to be empty.
        RecipeVault.Restore tidy --folder <folder with copies of backups> [--days <days, 30 if left out>]
            Shows the backups in the folder that are older than that, and deletes them after a yes. The newest
            always stays. Needs no key.

        The passphrase and the database's connection string are asked for, or read from the files named.
        They are never taken as arguments.
        """;

    /// <summary>What each command takes, and whether it has to be there.</summary>
    private static readonly Dictionary<string, Dictionary<string, bool>> Commands = new(StringComparer.Ordinal)
    {
        [NewKey] = new(StringComparer.Ordinal) { [Out] = true, [PassphraseFile] = false },
        [Check] = new(StringComparer.Ordinal) { [File] = true, [Key] = true, [PassphraseFile] = false },
        [Restore] = new(StringComparer.Ordinal) { [File] = true, [Key] = true, [PassphraseFile] = false, [ConnectionFile] = false },
        [Tidy] = new(StringComparer.Ordinal) { [Folder] = true, [Days] = false },
    };

    private readonly Dictionary<string, string> _options = new(StringComparer.Ordinal);

    private ToolArguments(string command) => Command = command;

    public string Command { get; }

    /// <summary>Null when they are not as <see cref="Usage"/> says.</summary>
    public static ToolArguments? Parse(string[] args)
    {
        if (args.Length % 2 == 0 || !Commands.TryGetValue(args[0], out var allowed))
        {
            return null;
        }

        var arguments = new ToolArguments(args[0]);
        for (var i = 1; i < args.Length; i += 2)
        {
            if (!allowed.ContainsKey(args[i]) || args[i + 1].Length == 0 || !arguments._options.TryAdd(args[i], args[i + 1]))
            {
                return null;
            }
        }

        return allowed.All(option => !option.Value || arguments._options.ContainsKey(option.Key)) ? arguments : null;
    }

    public string Required(string option) => _options[option];

    public string? Optional(string option) => _options.GetValueOrDefault(option);
}
