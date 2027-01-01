using System.Globalization;
using Npgsql;

namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>What may be logged of an error beside its type: a code, never its text.</summary>
internal static class ErrorCode
{
    public static string Of(Exception error) => error switch
    {
        BackupException backup => backup.Problem.ToString(),
        PostgresException postgres => "SQLSTATE " + postgres.SqlState,
        { InnerException: PostgresException postgres } => "SQLSTATE " + postgres.SqlState,
        IOException or UnauthorizedAccessException => "0x" + error.HResult.ToString("X8", CultureInfo.InvariantCulture),
        { InnerException: { } inner } => inner.GetType().Name,
        _ => "none",
    };
}
