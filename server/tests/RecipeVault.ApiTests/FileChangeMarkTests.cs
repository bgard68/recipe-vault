using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Testing;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>The mark that two processes of the app share through a file.</summary>
public sealed class FileChangeMarkTests : IDisposable
{
    private static readonly DateTimeOffset Start = new(2027, 1, 1, 8, 0, 0, TimeSpan.Zero);
    private readonly string _folder = Path.Combine(Path.GetTempPath(), "rv-mark-" + Guid.NewGuid().ToString("N"));
    private readonly MovableClock _clock = new(Start);
    private readonly FakeLogger<FileChangeMark> _log = new();

    private string MarkFilePath => Path.Combine(_folder, "data", "test.changed");

    private FileChangeMark Mark(string? path) => new(path is null ? null : new MarkFile(path), _clock, _log);

    public void Dispose()
    {
        if (Directory.Exists(_folder))
        {
            Directory.Delete(_folder, recursive: true);
        }
    }

    [Fact]
    public void What_one_process_sets_the_other_sees()
    {
        var here = Mark(MarkFilePath);
        var there = Mark(MarkFilePath);
        Assert.Equal(Start, there.Last());

        _clock.Advance(TimeSpan.FromHours(5));
        here.Set();

        Assert.Equal(Start + TimeSpan.FromHours(5), there.Last());
        Assert.Equal(Start + TimeSpan.FromHours(5), here.Last());
    }

    [Fact]
    public void A_start_and_a_missing_file_count_as_a_change_now_for_both()
    {
        var here = Mark(MarkFilePath);
        here.Set();
        _clock.Advance(TimeSpan.FromDays(3));
        Assert.Equal(Start, here.Last());
        Assert.Equal(Start + TimeSpan.FromDays(3), Mark(MarkFilePath).Last());
        Assert.Equal(Start + TimeSpan.FromDays(3), here.Last());

        _clock.Advance(TimeSpan.FromDays(1));
        File.Delete(MarkFilePath);
        Assert.Equal(Start + TimeSpan.FromDays(4), here.Last());
    }

    [Fact]
    public async Task Many_at_once_do_not_get_in_each_others_way()
    {
        var marks = Enumerable.Range(0, 8).Select(_ => Mark(MarkFilePath)).ToList();

        await Task.WhenAll(marks.Select(mark => Task.Run(() =>
        {
            for (var i = 0; i < 50; i++)
            {
                mark.Set();
            }
        })));

        Assert.All(marks, mark => Assert.Equal(Start, mark.Last()));
        Assert.Equal(0, _log.Collector.Count);
    }

    /// <summary>A file where the folder should be: nothing can be written, and the change must go on all the same.</summary>
    [Fact]
    public void A_disk_that_fails_is_reported_once_without_its_path_and_the_mark_is_not_known()
    {
        Directory.CreateDirectory(_folder);
        File.WriteAllText(Path.Combine(_folder, "data"), string.Empty);
        var mark = Mark(MarkFilePath);

        mark.Set();
        mark.Set();

        Assert.Null(mark.Last());
        Assert.Equal(1, _log.Collector.Count);
        Assert.DoesNotContain(_folder, $"{_log.LatestRecord.Message} {_log.LatestRecord.Exception}", StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void Without_a_disk_it_is_never_known()
    {
        var mark = Mark(null);
        mark.Set();
        Assert.Null(mark.Last());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("relative/folder")]
    public void On_Windows_only_a_whole_path_is_taken(string? home)
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection([new("HOME", home)]).Build();

        // On Linux the lasting disk has a fixed place, whatever HOME says.
        Assert.Equal(OperatingSystem.IsWindows() ? null : "/home/data/recipevault", FileChangeMark.Folder(configuration));
    }
}
