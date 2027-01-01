using System.Globalization;

namespace RecipeVault.DataCopy.Commands;

/// <summary>Says what a copy would do, and writes nothing.</summary>
internal sealed class PlanCommand(IDocumentSource source, IDocumentTarget target, TextWriter output, TimeProvider clock)
{
    public async Task<ExitCode> RunAsync(CancellationToken cancellationToken)
    {
        var from = await PartitionReader.OpenAsync(source, clock, cancellationToken);
        var to = await PartitionReader.OpenAsync(target, clock, cancellationToken);
        var names = new PartitionNames(from.Partitions);
        var survey = new Survey(from, target, names, output);
        await output.WriteLineAsync($"In {source.Name}:");
        foreach (var partition in names.InOrder)
        {
            await survey.ReadAsync(partition, cancellationToken);
        }

        await survey.SummarizeAsync();
        await output.WriteLineAsync(string.Create(CultureInfo.InvariantCulture, $"In {target.Name}: {to.DocumentCount} documents."));
        await survey.RequireCopyableAsync();
        await output.WriteLineAsync(to.DocumentCount == 0
            ? "A copy can start."
            : "A copy would be refused, unless the target holds the start of this same copy (--resume).");
        return ExitCode.Done;
    }
}
