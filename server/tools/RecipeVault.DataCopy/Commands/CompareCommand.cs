using System.Globalization;

namespace RecipeVault.DataCopy.Commands;

/// <summary>Reads both databases whole and says what differs. Writes nothing to either.</summary>
internal sealed class CompareCommand(IDocumentSource source, IDocumentTarget target, TextWriter output, TimeProvider clock)
{
    public async Task<ExitCode> RunAsync(CancellationToken cancellationToken)
    {
        var from = await PartitionReader.OpenAsync(source, clock, cancellationToken);
        var to = await PartitionReader.OpenAsync(target, clock, cancellationToken);
        var names = new PartitionNames(from.Partitions.Concat(to.Partitions));
        var comparison = new Comparison(target, clock);
        var read = 0;
        var found = 0;
        foreach (var partition in names.InOrder)
        {
            var before = comparison.Total;
            var expected = await from.FingerprintsAsync(partition, cancellationToken);
            var stored = await to.FingerprintsAsync(partition, cancellationToken);
            comparison.Add(names[partition], expected, stored);
            read += expected.Count;
            found += stored.Count;
            await output.WriteLineAsync(string.Create(
                CultureInfo.InvariantCulture,
                $"  {names[partition]}: {expected.Count} and {stored.Count} documents, {(comparison.Total == before ? "match" : "DIFFERENT")}"));
        }

        await output.WriteLineAsync(string.Create(
            CultureInfo.InvariantCulture,
            $"{source.Name}: {read} documents. {target.Name}: {found}. The same: {comparison.Same}. Ended during the run: {comparison.EndedMeanwhile}."));
        if (!target.KeepsVersions)
        {
            await output.WriteLineAsync($"Not compared: the versions, because {target.Name} gives every document a new one (_etag).");
        }

        foreach (var line in comparison.Lines)
        {
            await output.WriteLineAsync($"  {line}");
        }

        await output.WriteLineAsync(comparison.Total == 0 ? "No differences." : "There are differences. Do not switch.");
        return comparison.Total == 0 ? ExitCode.Done : ExitCode.Different;
    }
}
