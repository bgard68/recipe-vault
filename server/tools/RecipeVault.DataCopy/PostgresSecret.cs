using System.Text;

namespace RecipeVault.DataCopy;

/// <summary>PostgreSQL's connection string, which holds the password: from the environment, or typed without being shown.</summary>
internal static class PostgresSecret
{
    public const string Variable = "RECIPEVAULT_COPY_POSTGRES";

    /// <exception cref="CopyException">There is neither the variable nor somebody to ask.</exception>
    public static string Read(Func<string, string?> variable, TextWriter output)
    {
        if (variable(Variable) is { Length: > 0 } value)
        {
            return value;
        }

        if (Console.IsInputRedirected)
        {
            throw new CopyException($"Set {Variable}, or run this in a terminal, where it asks for the connection string.");
        }

        output.Write("PostgreSQL connection string (not shown): ");
        var typed = new StringBuilder();
        while (Console.ReadKey(intercept: true) is { Key: not ConsoleKey.Enter } key)
        {
            if (key.Key == ConsoleKey.Backspace)
            {
                typed.Length = Math.Max(0, typed.Length - 1);
            }
            else if (!char.IsControl(key.KeyChar))
            {
                typed.Append(key.KeyChar);
            }
        }

        output.WriteLine();
        return typed.ToString();
    }
}
