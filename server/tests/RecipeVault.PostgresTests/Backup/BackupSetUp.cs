using System.Collections.Concurrent;
using System.Security.Cryptography;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Npgsql;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.Postgres.Backup;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>The key pair of the tests: made once, because making one takes a while.</summary>
internal static class TestKeys
{
    public static RSA Private { get; } = Make();

    public static RSA Other { get; } = Make();

    private static RSA Make()
    {
        // The key itself is only made when it is first used. Used here, or two tests at once would each make one.
        var pair = RSA.Create(BackupPublicKey.MinBits);
        _ = pair.ExportRSAPublicKey();
        return pair;
    }
}

/// <summary>Everything a run needs but the database: a disk of its own, a key, a clock and a log.</summary>
internal sealed class BackupSetUp : IDisposable
{
    private readonly NpgsqlDataSource _source;
    private readonly bool _ownsDisk;

    /// <param name="disk">Another set-up's, for a second instance of the app.</param>
    public BackupSetUp(NpgsqlDataSource source, string? disk = null, bool ownsDisk = true)
    {
        _source = source;
        _ownsDisk = ownsDisk;
        Disk = disk ?? Path.Combine(Path.GetTempPath(), $"rv-backup-{Guid.NewGuid():N}");
        Directory.CreateDirectory(Disk);
    }

    public string Disk { get; }

    public string Folder => Path.Combine(Disk, Options.Folder);

    /// <summary>
    /// At noon, so that an hour more or less is the same day. Always the same day, long ago, so that nothing depends on
    /// when the tests run: files get their date from the real clock, and with one that is behind this clock, a file that
    /// is just being written would look hours old, and be swept up as left behind.
    /// </summary>
    public FakeTimeProvider Clock { get; } = new(new DateTimeOffset(2026, 1, 15, 12, 0, 0, TimeSpan.Zero));

    public BackupOptions Options { get; } = new() { PublicKey = BackupPublicKey.Export(TestKeys.Private) };

    public BackupStatus Status { get; } = new(BackupReport.Pending);

    public KeptLog Log { get; } = new();

    public IReadOnlyList<string> Backups => Files(BackupFolder.Ending);

    public IReadOnlyList<string> Partials => Files(BackupFolder.PartialEnding);

    public BackupRun Run(Func<string, Stream>? create = null, TimeProvider? clock = null) =>
        new(Options, Disk, _source, new PostgresPurge(_source, clock ?? Clock), Sweep(clock), clock ?? Clock, Status, Log.For<BackupRun>(), create);

    public BackupTrigger Trigger(Func<string, Stream>? create = null, TimeProvider? clock = null) =>
        new(Run(create, clock), Status, clock ?? Clock, Log.For<BackupTrigger>());

    /// <param name="trigger">Null for the sweep alone, as when backups are turned off.</param>
    public BackupHousekeeping Housekeeping(TimeProvider? clock = null, BackupTrigger? trigger = null) =>
        new(
            Sweep(clock),
            trigger is null ? null : new BackupRenewal(Options, Disk, trigger, clock ?? Clock, Log.For<BackupRenewal>()),
            clock ?? Clock,
            Log.For<BackupHousekeeping>());

    public string Header => Status.Current.ToHeader(Clock.GetUtcNow());

    private BackupSweep Sweep(TimeProvider? clock) => new(Options, Disk, clock ?? Clock, Status, Log.For<BackupSweep>());

    /// <summary>Runs on the next day, and returns the newest backup.</summary>
    public async Task<string> NextDayAsync()
    {
        Clock.Advance(TimeSpan.FromDays(1));
        await Run().RunAsync(default);
        return Backups[^1];
    }

    public void Dispose()
    {
        if (_ownsDisk)
        {
            Directory.Delete(Disk, recursive: true);
        }
    }

    private IReadOnlyList<string> Files(string ending) =>
        Directory.Exists(Folder) ? [.. Directory.GetFiles(Folder, "*" + ending).Order(StringComparer.Ordinal)] : [];
}

/// <summary>A real file, and something that happens before each write to it, which is told how much is there already.</summary>
internal sealed class WatchedFile(string path, Func<long, CancellationToken, Task> beforeWrite) : Stream
{
    private readonly FileStream _file = BackupFolder.CreateFile(path);

    public WatchedFile(string path, Func<long, Task> beforeWrite)
        : this(path, (length, _) => beforeWrite(length))
    {
    }

    public override bool CanRead => false;

    public override bool CanSeek => false;

    public override bool CanWrite => true;

    public override long Length => _file.Length;

    public override long Position
    {
        get => _file.Position;
        set => throw new NotSupportedException();
    }

    public override async ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
    {
        await beforeWrite(_file.Length, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        await _file.WriteAsync(buffer, cancellationToken);
    }

    public override void Flush() => _file.Flush();

    public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

    public override void SetLength(long value) => throw new NotSupportedException();

    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    public override ValueTask DisposeAsync() => _file.DisposeAsync();
}

/// <summary>Keeps every log entry whole: level, text and exception.</summary>
internal sealed class KeptLog
{
    private readonly ConcurrentQueue<(LogLevel Level, string Text)> _entries = new();

    public IReadOnlyList<(LogLevel Level, string Text)> Entries => [.. _entries];

    public string All => string.Join('\n', _entries.Select(entry => entry.Text));

    public ILogger<T> For<T>() => new Logger<T>(this);

    private sealed class Logger<T>(KeptLog log) : ILogger<T>
    {
        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            log._entries.Enqueue((logLevel, formatter(state, exception) + exception));
    }
}
