using System.Security.Cryptography;
using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;

namespace RecipeVault.Restore.Tests;

/// <summary><c>tidy</c>: which copies go, and that none does before a yes. No key is used anywhere.</summary>
public sealed class FolderTidyTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2027, 6, 30, 12, 0, 0, TimeSpan.Zero);

    private static readonly string PublicKey = MakePublicKey();

    private readonly string _folder = Directory.CreateTempSubdirectory("rv-tidy-").FullName;
    private readonly StringWriter _output = new();
    private readonly StringWriter _messages = new();
    private readonly List<string> _questions = [];

    private string[] Files => [.. Directory.GetFiles(_folder).Select(file => Path.GetFileName(file)).Order(StringComparer.Ordinal)];

    public void Dispose() => Directory.Delete(_folder, recursive: true);

    private Task<int> TidyAsync(string? answer, params string[] more)
    {
        var tool = new RestoreTool(
            _output,
            _messages,
            _ => throw new InvalidOperationException("No secret is needed."),
            question =>
            {
                // All that is to go has been shown by now, and nothing has gone.
                _questions.Add(question + "\n" + _messages);
                return answer;
            },
            new FixedClock());
        return tool.RunAsync(["tidy", "--folder", _folder, .. more], default);
    }

    private static string MakePublicKey()
    {
        using var pair = RSA.Create(BackupPublicKey.MinBits);
        return BackupPublicKey.Export(pair);
    }

    private async Task AddAsync(string name, double daysOld)
    {
        using var key = BackupPublicKey.Parse(PublicKey);
        var fileKey = RandomNumberGenerator.GetBytes(ChunkCipher.KeyBytes);
        await using var file = BackupFolder.CreateFile(Path.Combine(_folder, name));
        var header = new BackupHeader(Now.AddDays(-daysOld), 3, 100, "1", key.Id);
        var preamble = await BackupPreamble.WriteAsync(file, header, key.Wrap(fileKey), default);
        await BackupPayload.WriteAsync(new MemoryStream([1, 2, 3]), file, fileKey, preamble, long.MaxValue, default);
    }

    [Fact]
    public async Task After_a_yes_the_old_ones_go_by_the_date_in_the_file()
    {
        await AddAsync("a-oldest.rvbackup", 400);
        await AddAsync("b-old.rvbackup", 30.1);
        await AddAsync("c-just-young-enough.rvbackup", 29.9);
        await AddAsync("d-newest.rvbackup", 1);

        // The file's own date, which copying changes, says the opposite of what is in it.
        File.SetLastWriteTimeUtc(Path.Combine(_folder, "a-oldest.rvbackup"), Now.UtcDateTime);
        File.SetLastWriteTimeUtc(Path.Combine(_folder, "c-just-young-enough.rvbackup"), Now.UtcDateTime.AddYears(-3));

        Assert.Equal(RestoreTool.Done, await TidyAsync("yes"));

        Assert.Equal(["c-just-young-enough.rvbackup", "d-newest.rvbackup"], Files);
        var shown = Assert.Single(_questions);
        Assert.Contains("Delete these 2?", shown, StringComparison.Ordinal);
        Assert.Contains("2026-05-26 12:00 UTC, 3 documents, a-oldest.rvbackup", shown, StringComparison.Ordinal);
        Assert.Contains("b-old.rvbackup", shown, StringComparison.Ordinal);
        Assert.DoesNotContain("c-just", shown, StringComparison.Ordinal);
        Assert.Contains("The newest, which stays:\n  2027-06-29", shown, StringComparison.Ordinal);
        Assert.DoesNotContain(_folder, _messages.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("no")]
    [InlineData("")]
    [InlineData("y")]
    [InlineData(null)]
    public async Task Without_a_yes_nothing_goes(string? answer)
    {
        await AddAsync("old.rvbackup", 50);
        await AddAsync("new.rvbackup", 1);

        Assert.Equal(RestoreTool.Failed, await TidyAsync(answer));

        Assert.Equal(["new.rvbackup", "old.rvbackup"], Files);
        Assert.Contains("Nothing was deleted", _messages.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task The_newest_stays_whatever_its_age_and_nothing_is_asked()
    {
        await AddAsync("only.rvbackup", 900);

        Assert.Equal(RestoreTool.Done, await TidyAsync("yes"));

        Assert.Equal(["only.rvbackup"], Files);
        Assert.Empty(_questions);
    }

    [Fact]
    public async Task What_is_no_backup_by_its_contents_stays()
    {
        await AddAsync("new.rvbackup", 1);
        await AddAsync("old.rvbackup", 50);
        await AddAsync("old backup with another ending.bak", 50);
        await AddAsync("from-later.rvbackup", -5);
        foreach (var name in new[] { "holiday.jpg", "key.pem", "named-like-one.rvbackup" })
        {
            var file = Path.Combine(_folder, name);
            await File.WriteAllTextAsync(file, "mine");
            File.SetLastWriteTimeUtc(file, Now.UtcDateTime.AddYears(-3));
        }

        Assert.Equal(RestoreTool.Done, await TidyAsync(" YES "));

        Assert.Equal(
            ["from-later.rvbackup", "holiday.jpg", "key.pem", "named-like-one.rvbackup", "new.rvbackup", "old backup with another ending.bak"],
            Files);
        Assert.Contains("Left alone: 1 files", _messages.ToString(), StringComparison.Ordinal);
        Assert.Contains("Left alone: 1 backups that say they were made later", _messages.ToString(), StringComparison.Ordinal);
    }

    /// <summary>The good copies must not go for one that is only half there.</summary>
    [Fact]
    public async Task A_half_downloaded_newest_does_not_cost_the_last_whole_one()
    {
        await AddAsync("whole.rvbackup", 50);
        await AddAsync("half.rvbackup", 1);
        var half = Path.Combine(_folder, "half.rvbackup");
        await File.WriteAllBytesAsync(half, (await File.ReadAllBytesAsync(half))[..^20]);

        Assert.Equal(RestoreTool.Done, await TidyAsync("yes"));

        Assert.Equal(["half.rvbackup", "whole.rvbackup"], Files);
        Assert.Empty(_questions);
        Assert.Contains("Left alone: 1 files that are named like a backup but are none, or are damaged or cut off.", _messages.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task One_that_cannot_be_opened_is_named_and_left_and_the_others_go()
    {
        await AddAsync("a.rvbackup", 50);
        await AddAsync("in-use.rvbackup", 60);
        await AddAsync("new.rvbackup", 1);
        await using var open = new FileStream(Path.Combine(_folder, "in-use.rvbackup"), FileMode.Open, FileAccess.Read, FileShare.None);

        Assert.Equal(RestoreTool.Done, await TidyAsync("yes"));

        Assert.Equal(["in-use.rvbackup", "new.rvbackup"], Files);
        Assert.Contains("Left alone, because it could not be opened (IOException): in-use.rvbackup", _messages.ToString(), StringComparison.Ordinal);
        Assert.Contains("run check on it first", Assert.Single(_questions), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Another_limit_can_be_given()
    {
        await AddAsync("ten.rvbackup", 10);
        await AddAsync("new.rvbackup", 1);

        Assert.Equal(RestoreTool.Done, await TidyAsync("yes", "--days", "9"));

        Assert.Equal(["new.rvbackup"], Files);
    }

    [Theory]
    [InlineData("0")]
    [InlineData("-1")]
    [InlineData("3651")]
    [InlineData("SECRET")]
    [InlineData("99999999999")]
    public async Task A_limit_that_makes_no_sense_deletes_nothing(string days)
    {
        await AddAsync("old.rvbackup", 5000);
        await AddAsync("new.rvbackup", 1);

        Assert.Equal(RestoreTool.Failed, await TidyAsync("yes", "--days", days));

        Assert.Equal(2, Files.Length);
        Assert.DoesNotContain("SECRET", _messages.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task One_that_cannot_be_deleted_is_told_and_does_not_keep_the_others()
    {
        // A file that is open can be deleted on other systems.
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        await AddAsync("a.rvbackup", 50);
        await AddAsync("b.rvbackup", 60);
        await AddAsync("new.rvbackup", 1);
        await using var open = new FileStream(Path.Combine(_folder, "a.rvbackup"), FileMode.Open, FileAccess.Read, FileShare.Read);

        Assert.Equal(RestoreTool.Failed, await TidyAsync("yes"));

        Assert.Equal(["a.rvbackup", "new.rvbackup"], Files);
        Assert.Contains("1 deleted, 1 could not be.", _messages.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_folder_that_is_not_there_is_told()
    {
        var tool = new RestoreTool(_output, _messages, _ => "", _ => "yes");

        Assert.Equal(RestoreTool.Failed, await tool.RunAsync(["tidy", "--folder", Path.Combine(_folder, "none")], default));

        Assert.Contains("DirectoryNotFoundException", _messages.ToString(), StringComparison.Ordinal);
    }

    private sealed class FixedClock : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => Now;
    }
}
