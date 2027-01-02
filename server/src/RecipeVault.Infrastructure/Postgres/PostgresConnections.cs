using System.Net;
using Npgsql;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The app's connections to PostgreSQL, in one place so a test can pin their settings. Whatever the
/// connection string says about them, these hold: a small pool that empties itself, so that an idle app
/// lets the database sleep, and nothing of a query in an error or a log. Anywhere but on this machine the
/// connection must be encrypted to a server whose certificate is checked; a string that asks for less is refused.
/// </summary>
internal static class PostgresConnections
{
    public const int MaxPoolSize = 10;

    public const string IncompleteMessage = "Postgres:ConnectionString needs Host, Database and Username.";

    /// <summary>
    /// For each wait for the server, not for all that a command sends. When it is over, the driver asks the
    /// server on a second connection to cancel, for up to <see cref="ConnectTimeoutSeconds"/>. So both together
    /// stay under <see cref="PostgresCallLimit.MaxTime"/>, for a network that has fallen silent, with two seconds
    /// to spare: once in 40 test runs the two took a second longer than they add up to. (A database on this machine
    /// may be connected to without TLS, and then the driver tries twice: with it and without.)
    /// </summary>
    public const int CommandTimeoutSeconds = 8;

    /// <summary>For opening a connection, which may have to wake the database, and for waiting until one of the pool is free.</summary>
    public const int ConnectTimeoutSeconds = 10;

    /// <exception cref="InvalidOperationException">The settings cannot be used. The message never holds any of them.</exception>
    public static NpgsqlDataSource Create(PostgresOptions options) => NpgsqlDataSource.Create(Settings(options));

    public static NpgsqlConnectionStringBuilder Settings(PostgresOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        PostgresConnectionCheck.Check(options.ConnectionString, isHosted: false);
        var settings = new NpgsqlConnectionStringBuilder(options.ConnectionString);
        if (string.IsNullOrWhiteSpace(settings.Host) || string.IsNullOrWhiteSpace(settings.Username)
            || string.IsNullOrWhiteSpace(settings.Database))
        {
            throw new InvalidOperationException(IncompleteMessage);
        }

        // As strict as on App Service, wherever the app runs, unless the database is on the same machine.
        // On App Service DatabaseSelection has checked already, and there this machine is no exception.
        PostgresConnectionCheck.Check(options.ConnectionString, isHosted: !IsThisMachine(settings.Host));

        settings.ApplicationName = "recipevault";
        settings.Pooling = true;
        settings.MinPoolSize = 0;
        settings.MaxPoolSize = MaxPoolSize;
        settings.ConnectionIdleLifetime = 60;
        settings.ConnectionPruningInterval = 10;
        settings.KeepAlive = 0;
        settings.TcpKeepAlive = false;
        settings.Timeout = ConnectTimeoutSeconds;
        settings.CommandTimeout = CommandTimeoutSeconds;
        settings.IncludeErrorDetail = false;
        settings.LogParameters = false;
        settings.PersistSecurityInfo = false;

        // Nothing one call leaves on a connection reaches the next, and no setting of the server is changed
        // from here. Prepared statements would not work through a pooler that shares connections.
        settings.Options = null;
        settings.NoResetOnClose = false;
        settings.MaxAutoPrepare = 0;
        return settings;
    }

    /// <summary>One address of this machine. A list of hosts, or the path of a socket, is not.</summary>
    private static bool IsThisMachine(string host) =>
        string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase)
        || (IPAddress.TryParse(host, out var address) && IPAddress.IsLoopback(address));
}
