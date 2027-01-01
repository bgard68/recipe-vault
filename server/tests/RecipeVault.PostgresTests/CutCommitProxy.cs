using System.Net;
using System.Net.Sockets;

namespace RecipeVault.PostgresTests;

/// <summary>
/// Stands between the app and PostgreSQL and passes everything on, until the app sends COMMIT: that still
/// reaches the database, and then the app's connection is cut before the answer, as when a network fails at
/// the worst moment. Commits that it cut are counted. It can also fall silent: every connection stays open,
/// new ones too, and nothing gets through.
/// </summary>
internal sealed class CutCommitProxy : IAsyncDisposable
{
    private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
    private readonly CancellationTokenSource _stop = new();
    private readonly string _host;
    private readonly int _port;
    private readonly Task _accepting;
    private int _commits;
    private volatile bool _silent;

    public CutCommitProxy(string host, int port)
    {
        (_host, _port) = (host, port);
        _listener.Start();
        _accepting = AcceptAsync();
    }

    public int Port => ((IPEndPoint)_listener.LocalEndpoint).Port;

    public int Commits => _commits;

    public bool IsSilent
    {
        get => _silent;
        set => _silent = value;
    }

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        await _accepting;
        _listener.Stop();
        _stop.Dispose();
    }

    private async Task AcceptAsync()
    {
        var connections = new List<Task>();
        try
        {
            while (true)
            {
                connections.Add(RelayAsync(await _listener.AcceptTcpClientAsync(_stop.Token)));
            }
        }
        catch (OperationCanceledException)
        {
            // The test is over: this is how the loop ends.
        }

        await Task.WhenAll(connections);
    }

    private async Task RelayAsync(TcpClient app)
    {
        using (app)
        using (var database = new TcpClient())
        {
            await database.ConnectAsync(_host, _port, _stop.Token);
            var answers = CopyAsync(database.GetStream(), app.GetStream());
            if (!await CopyUntilCommitAsync(app, database))
            {
                database.Close();
            }

            // After a commit this ends when the database has answered it: there is nobody left to pass it on to.
            await answers;
        }
    }

    /// <summary>True when the app is cut off and the database has its COMMIT; false when the app went by itself.</summary>
    private async Task<bool> CopyUntilCommitAsync(TcpClient app, TcpClient database)
    {
        var (from, to) = (app.GetStream(), database.GetStream());
        var buffer = new byte[65536];
        try
        {
            while (await from.ReadAsync(buffer, _stop.Token) is var count and > 0)
            {
                if (_silent)
                {
                    continue;
                }

                var sent = buffer.AsMemory(0, count);
                var isCommit = IsCommit(sent.Span);
                if (isCommit)
                {
                    Interlocked.Increment(ref _commits);
                    app.Close();
                }

                await to.WriteAsync(sent, _stop.Token);
                if (isCommit)
                {
                    return true;
                }
            }
        }
        catch (Exception error) when (error is IOException or OperationCanceledException or ObjectDisposedException)
        {
            // One side is gone or the test is over, which is how a connection ends here.
        }

        return false;
    }

    /// <summary>The whole statement, with the zero byte that ends it: a BEGIN says READ COMMITTED.</summary>
    private static bool IsCommit(ReadOnlySpan<byte> sent) => sent.IndexOf("COMMIT\0"u8) >= 0;

    private async Task CopyAsync(NetworkStream from, NetworkStream to)
    {
        var buffer = new byte[65536];
        try
        {
            while (await from.ReadAsync(buffer, _stop.Token) is var count and > 0)
            {
                if (!_silent)
                {
                    await to.WriteAsync(buffer.AsMemory(0, count), _stop.Token);
                }
            }
        }
        catch (Exception error) when (error is IOException or OperationCanceledException or ObjectDisposedException)
        {
            // As above.
        }
    }
}
