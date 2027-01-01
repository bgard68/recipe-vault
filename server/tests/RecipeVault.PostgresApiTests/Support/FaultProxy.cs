using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Npgsql;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// Stands between the app and PostgreSQL, passes everything on and counts it, until a test makes it fail: a
/// server that is stopped, connections that are cut, one that falls silent, or one that refuses to sign
/// anybody in with an error of the test's choice.
/// </summary>
internal sealed class FaultProxy : IAsyncDisposable
{
    private readonly CancellationTokenSource _stop = new();
    private readonly ConcurrentDictionary<Relay, bool> _open = new();
    private readonly string _host;
    private readonly int _port;
    private TcpListener _listener;
    private Task _accepting;
    private volatile string? _refusal;
    private volatile bool _silent;
    private int _commitsUntilCut;
    private long _roundTrips;
    private long _statements;
    private int _connections;

    public FaultProxy(NpgsqlConnectionStringBuilder database)
    {
        (_host, _port) = (database.Host!, database.Port);
        _listener = new TcpListener(IPAddress.Loopback, 0);
        _listener.Start();
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        _accepting = AcceptAsync(_listener);

        // Without TLS, or nothing here could be read. It is refused anywhere but on this machine.
        App = new NpgsqlConnectionStringBuilder(database.ConnectionString) { Port = Port, SslMode = SslMode.Disable };
    }

    public int Port { get; }

    /// <summary>What the app connects through this with.</summary>
    public NpgsqlConnectionStringBuilder App { get; }

    public int Connections => Volatile.Read(ref _connections);

    /// <summary>How often the app sent something and then waited for the answer, signing in included.</summary>
    public long RoundTrips => Interlocked.Read(ref _roundTrips);

    /// <summary>What the database has answered: the sign-in, every command, and the driver's own, a BEGIN and a COMMIT too.</summary>
    public long Statements => Interlocked.Read(ref _statements);

    /// <summary>Takes no more connections and ends those there are: the port is closed, as when the server is down.</summary>
    public async Task StopServerAsync()
    {
        _listener.Stop();
        await _accepting;
        CutAll();
    }

    public void StartServer()
    {
        _listener = new TcpListener(IPAddress.Loopback, Port);
        _listener.Start();
        _accepting = AcceptAsync(_listener);
    }

    public void CutAll()
    {
        foreach (var relay in _open.Keys)
        {
            relay.Cut();
        }
    }

    /// <summary>From now on every new connection gets this SQLSTATE instead of a sign-in; null ends it. Ends those there are.</summary>
    public void RefuseWith(string? sqlState)
    {
        _refusal = sqlState;
        CutAll();
    }

    /// <summary>Keeps the connections and passes nothing on, as when a network loses everything without a word.</summary>
    public void FallSilent() => _silent = true;

    /// <summary>
    /// The <paramref name="number"/>th COMMIT from now still reaches the database, and the app is cut off before
    /// the answer. Counted over all connections.
    /// </summary>
    public void CutAtCommit(int number) => Volatile.Write(ref _commitsUntilCut, number);

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        _listener.Stop();
        await _accepting;
        CutAll();
        _stop.Dispose();
    }

    private async Task AcceptAsync(TcpListener listener)
    {
        try
        {
            while (true)
            {
                var app = await listener.AcceptTcpClientAsync(_stop.Token);
                Interlocked.Increment(ref _connections);
                _ = new Relay(this, app).RunAsync();
            }
        }
        catch (Exception error) when (error is OperationCanceledException or SocketException or ObjectDisposedException)
        {
            // The test stopped the server, or is over: this is how the loop ends.
        }
    }

    private sealed class Relay(FaultProxy proxy, TcpClient app)
    {
        private readonly TcpClient _database = new();
        private readonly byte[] _header = new byte[5];
        private int _headerLength;
        private int _bodyLeft;
        private volatile bool _answered = true;

        public void Cut()
        {
            app.Close();
            _database.Close();
        }

        public async Task RunAsync()
        {
            proxy._open[this] = true;
            try
            {
                if (proxy._refusal is { } sqlState)
                {
                    await RefuseAsync(sqlState);
                    return;
                }

                await _database.ConnectAsync(proxy._host, proxy._port, proxy._stop.Token);
                await Task.WhenAny(FromAppAsync(), FromDatabaseAsync());
            }
            catch (Exception error) when (IsEnd(error))
            {
                // One side is gone or the test is over, which is how a connection ends here.
            }
            finally
            {
                proxy._open.TryRemove(this, out _);
                Cut();
            }
        }

        private async Task FromAppAsync()
        {
            var (from, to) = (app.GetStream(), _database.GetStream());
            var buffer = new byte[65536];
            try
            {
                while (await from.ReadAsync(buffer, proxy._stop.Token) is var count and > 0)
                {
                    if (_answered)
                    {
                        _answered = false;
                        Interlocked.Increment(ref proxy._roundTrips);
                    }

                    if (proxy._silent)
                    {
                        continue;
                    }

                    var isLast = IsCommit(buffer.AsSpan(0, count)) && Interlocked.Decrement(ref proxy._commitsUntilCut) == 0;
                    if (isLast)
                    {
                        app.Close();
                    }

                    await to.WriteAsync(buffer.AsMemory(0, count), proxy._stop.Token);
                    if (isLast)
                    {
                        // Until the database has answered, so that the commit is done when the app's call fails.
                        _ = await to.ReadAsync(buffer, proxy._stop.Token);
                        return;
                    }
                }
            }
            catch (Exception error) when (IsEnd(error))
            {
                // As above.
            }
        }

        private async Task FromDatabaseAsync()
        {
            var (from, to) = (_database.GetStream(), app.GetStream());
            var buffer = new byte[65536];
            try
            {
                while (await from.ReadAsync(buffer, proxy._stop.Token) is var count and > 0)
                {
                    if (proxy._silent)
                    {
                        continue;
                    }

                    _answered = true;
                    Count(buffer.AsSpan(0, count));
                    await to.WriteAsync(buffer.AsMemory(0, count), proxy._stop.Token);
                }
            }
            catch (Exception error) when (IsEnd(error))
            {
                // As above.
            }
        }

        /// <summary>Counts ReadyForQuery. Every message is a letter, a length that includes itself, and the rest.</summary>
        private void Count(ReadOnlySpan<byte> sent)
        {
            while (sent.Length > 0)
            {
                if (_bodyLeft > 0)
                {
                    var skipped = Math.Min(_bodyLeft, sent.Length);
                    _bodyLeft -= skipped;
                    sent = sent[skipped..];
                    continue;
                }

                _header[_headerLength++] = sent[0];
                sent = sent[1..];
                if (_headerLength == _header.Length)
                {
                    _headerLength = 0;
                    _bodyLeft = BinaryPrimitives.ReadInt32BigEndian(_header.AsSpan(1)) - 4;
                    if (_header[0] == (byte)'Z')
                    {
                        Interlocked.Increment(ref proxy._statements);
                    }
                }
            }
        }

        /// <summary>Answers the app's first message with an error, as a server does that does not let anybody in.</summary>
        private async Task RefuseAsync(string sqlState)
        {
            var stream = app.GetStream();
            var length = new byte[4];
            await stream.ReadExactlyAsync(length, proxy._stop.Token);
            await stream.ReadExactlyAsync(new byte[BinaryPrimitives.ReadInt32BigEndian(length) - 4], proxy._stop.Token);
            var fields = Encoding.UTF8.GetBytes($"SFATAL\0VFATAL\0C{sqlState}\0MSECRET-SERVER-TEXT\0DSECRET-SERVER-DETAIL\0\0");
            var message = new byte[5 + fields.Length];
            message[0] = (byte)'E';
            BinaryPrimitives.WriteInt32BigEndian(message.AsSpan(1), fields.Length + 4);
            fields.CopyTo(message, 5);
            await stream.WriteAsync(message, proxy._stop.Token);
        }

        /// <summary>The whole statement, with the zero byte that ends it: a BEGIN says READ COMMITTED.</summary>
        private static bool IsCommit(ReadOnlySpan<byte> sent) => sent.IndexOf("COMMIT\0"u8) >= 0;

        private static bool IsEnd(Exception error) =>
            error is IOException or SocketException or OperationCanceledException or ObjectDisposedException or InvalidOperationException;
    }
}
