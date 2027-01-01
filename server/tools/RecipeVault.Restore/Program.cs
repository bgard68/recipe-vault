using RecipeVault.Restore;

using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, pressed) =>
{
    // So that a restore is undone in good order instead of being cut off.
    pressed.Cancel = true;
    stop.Cancel();
};

return await new RestoreTool(Console.Out, Console.Error, HiddenPrompt.Ask, Answer).RunAsync(args, stop.Token);

static string? Answer(string question)
{
    Console.Error.Write(question + " ");
    return Console.ReadLine();
}
