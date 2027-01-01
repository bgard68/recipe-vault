using System.Text;

namespace RecipeVault.Restore;

/// <summary>Asks for a secret on the console and shows nothing of it, not even its length.</summary>
internal static class HiddenPrompt
{
    /// <exception cref="ToolException">There is nobody to ask.</exception>
    public static string Ask(string question)
    {
        if (Console.IsInputRedirected)
        {
            throw new ToolException("There is no console to ask for a secret. Name a file that holds it instead.");
        }

        Console.Error.Write(question + ": ");
        var typed = new StringBuilder();
        while (true)
        {
            var key = Console.ReadKey(intercept: true);
            if (key.Key == ConsoleKey.Enter)
            {
                Console.Error.WriteLine();
                return typed.ToString();
            }

            if (key.Key == ConsoleKey.Backspace)
            {
                typed.Length = Math.Max(0, typed.Length - 1);
            }
            else if (!char.IsControl(key.KeyChar))
            {
                typed.Append(key.KeyChar);
            }
        }
    }
}
