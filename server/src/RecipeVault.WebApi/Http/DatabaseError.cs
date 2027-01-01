using System.Data.Common;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// What may be logged of an error that came from the database: the types of the exceptions, the database's own
/// error code and the stack. Never their text, which can quote what a user wrote (the database's) or name the
/// server and the account (the driver's).
/// </summary>
internal static class DatabaseError
{
    /// <summary>Whether a database driver's exception is anywhere in <paramref name="error"/>, however deep.</summary>
    public static bool IsIn(Exception? error) => error is not null && Chain(error).Any(e => e is DbException);

    /// <summary>Types and codes, the outermost first: <c>InvalidOperationException, PostgresException 42P01</c>.</summary>
    public static string Describe(Exception error) =>
        string.Join(", ", Chain(error).Select(e => e is DbException { SqlState: { Length: > 0 } code }
            ? $"{e.GetType().Name} {LogSafe.Text(code)}"
            : e.GetType().Name));

    /// <summary>Where each of them was thrown, the outermost first. Only the code's own names are in a stack.</summary>
    public static string StackOf(Exception error) =>
        string.Join(
            Environment.NewLine,
            Chain(error).Where(e => e.StackTrace is not null).Select(e => $"{e.GetType().Name}{Environment.NewLine}{e.StackTrace}"));

    private static IEnumerable<Exception> Chain(Exception error)
    {
        IEnumerable<Exception> inner = error switch
        {
            AggregateException several => several.InnerExceptions,
            { InnerException: { } one } => [one],
            _ => [],
        };
        return inner.SelectMany(Chain).Prepend(error);
    }
}
