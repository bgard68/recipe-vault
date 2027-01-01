using System.Security.Cryptography;
using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;

namespace RecipeVault.Restore.Tests;

/// <summary>The tool as it is used, but for the console. No test reaches a database.</summary>
public sealed class RestoreToolTests : IDisposable
{
    private const string Passphrase = "SECRET made-up passphrase";

    private readonly string _folder = Directory.CreateTempSubdirectory("rv-restore-").FullName;
    private readonly StringWriter _output = new();
    private readonly StringWriter _messages = new();
    private readonly List<string> _asked = [];

    private string KeyPath => Path.Combine(_folder, "key.pem");

    private string BackupPath => Path.Combine(_folder, "one" + BackupFolder.Ending);

    public void Dispose() => Directory.Delete(_folder, recursive: true);

    /// <summary>Runs it with these answers to its questions; a question too many fails the test.</summary>
    private Task<int> RunAsync(string[] args, params string[] answers)
    {
        var left = new Queue<string>(answers);
        return new RestoreTool(_output, _messages, _ => left.Dequeue(), _ => throw new InvalidOperationException("No question but for a secret was expected.")).RunAsync(args, default);
    }

    /// <summary>As above, with an answer to the one question that is not secret, which is kept.</summary>
    private Task<int> RestoreAsync(string connection, string? answer, CancellationToken cancellationToken = default)
    {
        var left = new Queue<string>([Passphrase, connection]);
        var tool = new RestoreTool(_output, _messages, _ => left.Dequeue(), question =>
        {
            // What it is about has been shown by now.
            _asked.Add(_messages + question);
            return answer;
        });
        return tool.RunAsync(["restore", "--file", BackupPath, "--key", KeyPath], cancellationToken);
    }

    private async Task<string> NewKeyAsync()
    {
        Assert.Equal(RestoreTool.Done, await RunAsync(["new-key", "--out", KeyPath], Passphrase, Passphrase));
        return _output.ToString().Trim();
    }

    private async Task WriteBackupAsync(string publicKey)
    {
        using var key = BackupPublicKey.Parse(publicKey);
        var fileKey = RandomNumberGenerator.GetBytes(ChunkCipher.KeyBytes);
        await using var file = BackupFolder.CreateFile(BackupPath);
        var header = new BackupHeader(new DateTimeOffset(2027, 1, 1, 8, 30, 0, TimeSpan.Zero), 3, 2_500_000, "1", key.Id);
        var preamble = await BackupPreamble.WriteAsync(file, header, key.Wrap(fileKey), default);
        await BackupPayload.WriteAsync(new MemoryStream([1, 2, 3]), file, fileKey, preamble, long.MaxValue, default);
    }

    private void AssertNothingSecretSaid()
    {
        Assert.DoesNotContain("SECRET", _output.ToString() + _messages, StringComparison.Ordinal);
        Assert.DoesNotContain("PRIVATE KEY", _output.ToString() + _messages, StringComparison.Ordinal);
        Assert.DoesNotContain(_folder, _output.ToString() + _messages, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_new_key_prints_the_public_half_and_stores_the_other_locked()
    {
        var publicKey = await NewKeyAsync();

        using var parsed = BackupPublicKey.Parse(publicKey);
        var stored = await File.ReadAllTextAsync(KeyPath);
        Assert.StartsWith("-----BEGIN ENCRYPTED PRIVATE KEY-----", stored, StringComparison.Ordinal);
        using var opened = await KeyFile.OpenAsync(KeyPath, Passphrase, default);
        Assert.Equal(parsed.Id, BackupPublicKey.IdOf(opened));
        AssertNothingSecretSaid();
    }

    [Fact]
    public async Task A_key_file_is_never_written_over()
    {
        await NewKeyAsync();
        var before = await File.ReadAllTextAsync(KeyPath);

        Assert.Equal(RestoreTool.Failed, await RunAsync(["new-key", "--out", KeyPath], Passphrase, Passphrase));

        Assert.Equal(before, await File.ReadAllTextAsync(KeyPath));
        AssertNothingSecretSaid();
    }

    [Theory]
    [InlineData("SECRET short", "SECRET shor_")]
    [InlineData("SECRET", "SECRET")]
    public async Task A_passphrase_that_is_short_or_mistyped_makes_no_key(string first, string second)
    {
        Assert.Equal(RestoreTool.Failed, await RunAsync(["new-key", "--out", KeyPath], first, second));

        Assert.False(File.Exists(KeyPath));
        AssertNothingSecretSaid();
    }

    [Fact]
    public async Task A_backup_is_checked_with_the_passphrase_from_a_file()
    {
        await WriteBackupAsync(await NewKeyAsync());
        var passphraseFile = Path.Combine(_folder, "passphrase.txt");
        await File.WriteAllTextAsync(passphraseFile, Passphrase + "\r\n");

        Assert.Equal(
            RestoreTool.Done,
            await RunAsync(["check", "--file", BackupPath, "--key", KeyPath, "--passphrase-file", passphraseFile]));

        Assert.Contains("Backup of 2027-01-01 08:30 UTC: 3 documents, 2.5 MB.", _messages.ToString(), StringComparison.Ordinal);
        Assert.Contains("whole and unchanged", _messages.ToString(), StringComparison.Ordinal);
        AssertNothingSecretSaid();
    }

    [Fact]
    public async Task A_wrong_passphrase_a_damaged_backup_and_a_missing_file_fail()
    {
        await WriteBackupAsync(await NewKeyAsync());

        Assert.Equal(RestoreTool.Failed, await RunAsync(["check", "--file", BackupPath, "--key", KeyPath], "SECRET but another one"));
        Assert.Contains("does not open", _messages.ToString(), StringComparison.Ordinal);

        Assert.Equal(RestoreTool.Failed, await RunAsync(["check", "--file", BackupPath + "x", "--key", KeyPath], Passphrase));
        Assert.Contains("FileNotFoundException", _messages.ToString(), StringComparison.Ordinal);

        var bytes = await File.ReadAllBytesAsync(BackupPath);
        await File.WriteAllBytesAsync(BackupPath, bytes[..^1]);
        Assert.Equal(RestoreTool.Failed, await RunAsync(["restore", "--file", BackupPath, "--key", KeyPath], Passphrase, "Host=localhost;Database=d;Username=u;Password=SECRET"));
        Assert.Contains("The end of the backup is missing.", _messages.ToString(), StringComparison.Ordinal);
        AssertNothingSecretSaid();
    }

    [Theory]
    [InlineData("Host=db.example.com;Database=d;Username=u;Password=SECRET")]
    [InlineData("SECRET")]
    public async Task A_connection_that_is_weak_or_unreadable_is_refused_without_repeating_it(string connection)
    {
        await WriteBackupAsync(await NewKeyAsync());

        Assert.Equal(RestoreTool.Failed, await RunAsync(["restore", "--file", BackupPath, "--key", KeyPath], Passphrase, connection));

        Assert.Contains("Postgres:ConnectionString", _messages.ToString(), StringComparison.Ordinal);
        AssertNothingSecretSaid();
    }

    /// <summary>Port 1 of this machine, where no database is.</summary>
    private const string Nowhere = "Host=localhost;Port=1;Database=made-up;Username=SECRET-user;Password=SECRET";

    [Theory]
    [InlineData("no")]
    [InlineData("y")]
    [InlineData("")]
    [InlineData(null)]
    public async Task A_restore_shows_where_it_goes_and_needs_a_yes(string? answer)
    {
        await WriteBackupAsync(await NewKeyAsync());

        Assert.Equal(RestoreTool.Failed, await RestoreAsync(Nowhere, answer));

        var asked = Assert.Single(_asked);
        Assert.Contains("  server:   localhost\n  database: made-up", asked, StringComparison.Ordinal);
        Assert.EndsWith("Restore into this database? Type yes:", asked, StringComparison.Ordinal);
        Assert.EndsWith("The answer was not yes. Nothing was restored.", _messages.ToString().TrimEnd(), StringComparison.Ordinal);
        AssertNothingSecretSaid();
    }

    [Fact]
    public async Task A_database_that_is_not_there_is_told_after_the_yes()
    {
        await WriteBackupAsync(await NewKeyAsync());

        Assert.Equal(RestoreTool.Failed, await RestoreAsync(Nowhere, "yes"));

        Assert.Single(_asked);
        Assert.Contains("The database cannot be reached, or the connection was lost (", _messages.ToString(), StringComparison.Ordinal);
        Assert.EndsWith("). Nothing was restored.", _messages.ToString().TrimEnd(), StringComparison.Ordinal);
        AssertNothingSecretSaid();
    }

    [Fact]
    public async Task One_that_is_stopped_says_that_nothing_was_restored()
    {
        await WriteBackupAsync(await NewKeyAsync());

        Assert.Equal(RestoreTool.Failed, await RestoreAsync(Nowhere, "yes", new CancellationToken(canceled: true)));

        Assert.EndsWith("Stopped. Nothing was restored.", _messages.ToString().TrimEnd(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_folder_that_is_not_there_is_told_before_a_passphrase_is_asked_for()
    {
        Assert.Equal(RestoreTool.Failed, await RunAsync(["new-key", "--out", Path.Combine(_folder, "none", "key.pem")]));

        Assert.Equal("The folder for the new key file is not there. Make it first. No key was made.", _messages.ToString().Trim());
        Assert.False(Directory.Exists(Path.Combine(_folder, "none")));
    }

    [Theory]
    [InlineData]
    [InlineData("SECRET")]
    [InlineData("new-key")]
    [InlineData("new-key", "--out")]
    [InlineData("new-key", "--out", "")]
    [InlineData("new-key", "--out", "a", "--out", "b")]
    [InlineData("new-key", "--out", "a", "--passphrase", "SECRET")]
    [InlineData("new-key", "--out", "a", "--passphrase=SECRET")]
    [InlineData("check", "--file", "a")]
    [InlineData("check", "--file", "a", "--key", "b", "--connection-file", "c")]
    [InlineData("restore", "--file", "a", "--key", "b", "--connection", "SECRET")]
    [InlineData("tidy")]
    [InlineData("tidy", "--days", "30")]
    [InlineData("tidy", "--folder", "a", "--yes", "yes")]
    public async Task Anything_else_shows_how_it_is_used_and_does_nothing(params string[] args)
    {
        Assert.Equal(RestoreTool.WrongUse, await RunAsync(args));

        Assert.Contains("RecipeVault.Restore new-key", _messages.ToString(), StringComparison.Ordinal);
        AssertNothingSecretSaid();
    }
}
