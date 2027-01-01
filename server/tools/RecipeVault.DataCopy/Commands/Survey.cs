using System.Globalization;

namespace RecipeVault.DataCopy.Commands;

/// <summary>
/// One reading of everything in the source, before anything is written: that every document is of a known
/// kind, can be read, and can be stored in the target. Says what there is, by partition and in all.
/// </summary>
internal sealed class Survey(PartitionReader source, IDocumentTarget target, PartitionNames names, TextWriter output)
{
    private readonly SortedDictionary<string, int> _problems = new(StringComparer.Ordinal);

    public Tally Total { get; } = new();

    public int Ended { get; private set; }

    /// <summary>Returns the partition's fingerprints, for whoever compares them.</summary>
    public async Task<Dictionary<string, Fingerprint>> ReadAsync(string partition, CancellationToken cancellationToken)
    {
        var found = new Dictionary<string, Fingerprint>(StringComparer.Ordinal);
        var here = new Tally();
        var ended = await source.ReadAsync(
            partition,
            document =>
            {
                var fingerprint = Fingerprint.Of(document);
                found[document.Id] = fingerprint;
                here.Add(document);
                Total.Add(document);
                if (!fingerprint.IsReadable)
                {
                    Problem("cannot be read");
                }
                else if (target.WhyNot(document) is { } reason)
                {
                    Problem(reason);
                }

                return Task.CompletedTask;

                void Problem(string what)
                {
                    var line = $"{names[partition]}: {document.Kind.Name}, {what}";
                    _problems[line] = _problems.GetValueOrDefault(line) + 1;
                }
            },
            cancellationToken);
        Ended += ended;
        await output.WriteLineAsync($"  {names[partition]}: {here}{(ended > 0 ? $"; {ended} already ended, not copied" : "")}");
        return found;
    }

    public async Task SummarizeAsync()
    {
        await output.WriteLineAsync(string.Create(
            CultureInfo.InvariantCulture,
            $"In all: {names.Users} users, {names.Links} links, {Total.Documents} documents ({Total})."));
        await output.WriteLineAsync(string.Create(
            CultureInfo.InvariantCulture,
            $"{Total.TextBytes} bytes of text, {Total.PictureBytes} bytes of pictures, {Total.Ending} documents that end by themselves, {Ended} already ended."));
    }

    /// <exception cref="CopyException">Something cannot be copied.</exception>
    public async Task RequireCopyableAsync()
    {
        foreach (var (line, count) in _problems)
        {
            await output.WriteLineAsync(string.Create(CultureInfo.InvariantCulture, $"  {line}: {count}"));
        }

        if (_problems.Count > 0)
        {
            throw new CopyException("The documents above cannot be copied as they are. Nothing was written.");
        }
    }
}
