using Npgsql;

namespace RecipeVault.Infrastructure;

/// <summary>
/// Refuses a PostgreSQL connection string before anything connects with it: one the driver cannot
/// read, and on App Service one that would send the password and the recipes over a connection that
/// proves less than <c>SSL Mode=VerifyFull</c> with <c>Channel Binding=Require</c>. Read with the
/// driver's own parser, so what is checked is what the driver will do. The messages are fixed texts:
/// the connection string holds a password.
/// </summary>
public static class PostgresConnectionCheck
{
    public const string UnreadableMessage =
        "Postgres:ConnectionString cannot be read. It has to be in Npgsql's form, " +
        "Host=...;Database=...;Username=...;Password=...;SSL Mode=VerifyFull;Channel Binding=Require, " +
        "and not an address that starts with postgresql://.";

    public const string WeakTransportMessage =
        "Postgres:ConnectionString has to contain SSL Mode=VerifyFull and Channel Binding=Require on Azure App Service. " +
        "Anything weaker is refused, and so is leaving either out.";

    /// <param name="connectionString">The value of the setting.</param>
    /// <param name="isHosted">Whether the app runs on App Service; a developer's own database may have no TLS.</param>
    public static void Check(string connectionString, bool isHosted)
    {
        var connection = Read(connectionString);
        if (isHosted && (connection.SslMode != SslMode.VerifyFull || connection.ChannelBinding != ChannelBinding.Require))
        {
            throw new InvalidOperationException(WeakTransportMessage);
        }
    }

    private static NpgsqlConnectionStringBuilder Read(string connectionString)
    {
        try
        {
            return new NpgsqlConnectionStringBuilder(connectionString);
        }
        catch (Exception error) when (error is ArgumentException or FormatException or KeyNotFoundException)
        {
            // What the driver throws for a string it cannot read. Left out on purpose, as an inner
            // exception too: its message can quote a part of the string, and this one ends up in a log.
            throw new InvalidOperationException(UnreadableMessage);
        }
    }
}
