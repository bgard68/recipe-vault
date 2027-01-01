using System.Globalization;

namespace RecipeVault.DataCopy.Commands;

/// <summary>
/// Copies everything that is not in the target yet. Reads the whole source once before it writes, so a
/// document that cannot be copied stops it while the target is still as it was.
/// <para>
/// With <paramref name="resume"/> the target may hold documents. That it is the start of this same copy is
/// not taken from a mark left there but proven: every document in it has to be one of the source's, unchanged.
/// </para>
/// </summary>
internal sealed class CopyCommand(IDocumentSource source, IDocumentTarget target, bool resume, TextWriter output, TimeProvider clock)
{
    public async Task<ExitCode> RunAsync(CancellationToken cancellationToken)
    {
        var from = await PartitionReader.OpenAsync(source, clock, cancellationToken);
        var to = await PartitionReader.OpenAsync(target, clock, cancellationToken);
        if (to.DocumentCount > 0 && !resume)
        {
            throw new CopyException(string.Create(
                CultureInfo.InvariantCulture,
                $"{target.Name} holds {to.DocumentCount} documents already, so nothing was written. If they are from this same copy, stopped before its end, run it again with --resume."));
        }

        var names = new PartitionNames(from.Partitions.Concat(to.Partitions));
        var stored = await CheckAsync(from, to, names, cancellationToken);
        await WriteAsync(from, names, stored, cancellationToken);
        return ExitCode.Done;
    }

    /// <summary>The ids that are in the target already, by partition.</summary>
    private async Task<Dictionary<string, HashSet<string>>> CheckAsync(
        PartitionReader from, PartitionReader to, PartitionNames names, CancellationToken cancellationToken)
    {
        var survey = new Survey(from, target, names, output);
        var comparison = new Comparison(target, clock);
        var stored = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        await output.WriteLineAsync($"Reading {source.Name}:");
        foreach (var partition in names.InOrder)
        {
            var expected = await survey.ReadAsync(partition, cancellationToken);
            var found = await to.FingerprintsAsync(partition, cancellationToken);
            comparison.Add(names[partition], expected, found, mayBeMissing: true);
            stored[partition] = [.. found.Keys];
        }

        await survey.SummarizeAsync();
        await survey.RequireCopyableAsync();
        if (comparison.Total > 0)
        {
            foreach (var line in comparison.Lines)
            {
                await output.WriteLineAsync($"  {line}");
            }

            throw new CopyException($"{target.Name} holds something else than the start of this copy. Nothing was written.");
        }

        return stored;
    }

    private async Task WriteAsync(
        PartitionReader from, PartitionNames names, Dictionary<string, HashSet<string>> stored, CancellationToken cancellationToken)
    {
        var total = new Tally();
        var there = 0;
        await output.WriteLineAsync($"Writing to {target.Name}:");
        foreach (var partition in names.InOrder)
        {
            var written = new Tally();
            await from.ReadAsync(
                partition,
                async document =>
                {
                    if (stored[partition].Contains(document.Id))
                    {
                        there++;
                        return;
                    }

                    await target.InsertAsync(document, cancellationToken);
                    written.Add(document);
                    total.Add(document);
                },
                cancellationToken);
            await output.WriteLineAsync($"  {names[partition]}: {written}");
        }

        await output.WriteLineAsync(string.Create(
            CultureInfo.InvariantCulture, $"Written: {total.Documents}. There already: {there}. Now run compare."));
        if (!target.KeepsVersions)
        {
            await output.WriteLineAsync(
                $"{target.Name} gave every document a new version (_etag), and a new time of its last write. Pages of the app that are open have to be loaded again before they can save.");
        }
    }
}
