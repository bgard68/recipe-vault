using System.Net.Sockets;
using Npgsql;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Turns a PostgreSQL failure that is the store's state into the Application's
/// <see cref="RecipeStoreException"/>, as the Cosmos DB stores do with theirs. Every other failure, such as
/// a missing table or a right the app's role does not have, is a bug or a wrong set-up and stays what it was.
/// </summary>
internal static class PostgresFailures
{
    /// <summary>What a request is told to wait when every connection is taken.</summary>
    public static readonly TimeSpan BusyRetryAfter = TimeSpan.FromSeconds(5);

    /// <summary>The translated exception, or null when <paramref name="exception"/> is not one this translates.</summary>
    public static RecipeStoreException? Translate(Exception? exception) => exception switch
    {
        PostgresException postgres => Translate(postgres),
        NpgsqlException { InnerException: IOException or SocketException or TimeoutException } => Unavailable(exception),

        // The driver passes on a failed look-up of the host's name, and its own time limit, as they are.
        SocketException or TimeoutException => Unavailable(exception),
        _ => null,
    };

    /// <summary>Two transactions waited for each other and this one was ended: nothing of it is stored.</summary>
    public static bool IsDeadlock(Exception exception) =>
        exception is PostgresException { SqlState: PostgresErrorCodes.DeadlockDetected or PostgresErrorCodes.SerializationFailure };

    /// <summary>The connection is gone, as after the database slept or restarted, so another one may well work.</summary>
    public static bool IsConnectionLost(Exception exception) => exception switch
    {
        PostgresException postgres => postgres.SqlState
            is PostgresErrorCodes.AdminShutdown or PostgresErrorCodes.CrashShutdown or IdleSessionTimeout
            || IsConnectionClass(postgres),
        NpgsqlException { InnerException: IOException or SocketException } => true,
        SocketException => true,
        _ => false,
    };

    /// <summary>Runs <paramref name="call"/> and rethrows a translatable failure as <see cref="RecipeStoreException"/>.</summary>
    public static async Task<T> TranslateAsync<T>(Func<Task<T>> call)
    {
        try
        {
            return await call();
        }
        catch (Exception error) when (Translate(error) is { } translated)
        {
            // Not swallowed: rethrown as the Application's exception, with the original inside.
            throw translated;
        }
    }

    private const string IdleSessionTimeout = "57P05";
    private const string IdleInTransactionTimeout = "25P03";
    private const string TransactionTimeout = "25P04";

    private static RecipeStoreException? Translate(PostgresException error) => error.SqlState switch
    {
        PostgresErrorCodes.TooManyConnections or PostgresErrorCodes.LockNotAvailable =>
            new RecipeStoreException(RecipeStoreFailureKind.Throttled, BusyRetryAfter, CodeOf(error), error),

        // The password is wrong, or the role may not sign in. That lasts until somebody mends it.
        PostgresErrorCodes.InvalidPassword or PostgresErrorCodes.InvalidAuthorizationSpecification =>
            new RecipeStoreException(RecipeStoreFailureKind.Unavailable, retryAfter: null, CodeOf(error), error) { CredentialFailed = true },

        // Cancelled by the server's own time limit: the app's cancellation is an OperationCanceledException.
        PostgresErrorCodes.QueryCanceled
            or PostgresErrorCodes.AdminShutdown
            or PostgresErrorCodes.CrashShutdown
            or PostgresErrorCodes.CannotConnectNow
            or IdleSessionTimeout
            or IdleInTransactionTimeout
            or TransactionTimeout

            // Somebody holds writes back, as while the recipes are being moved.
            or PostgresErrorCodes.ReadOnlySqlTransaction

            // Only after the gateway has tried again a few times.
            or PostgresErrorCodes.DeadlockDetected
            or PostgresErrorCodes.SerializationFailure => Unavailable(error),

        // 53: no memory, no space, or a used-up allowance, which is what 53000 is on Neon. 58: the server's
        // own system failed, as when it cannot read or write a file.
        // XX000, 55000 and 57P04 are left as they are, although Neon may use them for states of its own: each
        // can also be a fault to find, and what Neon really sends has not been recorded yet.
        _ => IsConnectionClass(error)
            || error.SqlState.StartsWith("53", StringComparison.Ordinal)
            || error.SqlState.StartsWith("58", StringComparison.Ordinal) ? Unavailable(error) : null,
    };

    private static bool IsConnectionClass(PostgresException error) => error.SqlState.StartsWith("08", StringComparison.Ordinal);

    private static RecipeStoreException Unavailable(Exception error) =>
        new(RecipeStoreFailureKind.Unavailable, retryAfter: null, error is PostgresException postgres ? CodeOf(postgres) : null, error);

    /// <summary>
    /// PostgreSQL gives a failed call no id to look it up by. Its error code goes in that place, because
    /// the web layer logs it there and logs nothing else of the error.
    /// </summary>
    private static string CodeOf(PostgresException error) => "SQLSTATE " + error.SqlState;
}
