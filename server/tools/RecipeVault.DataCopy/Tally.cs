using System.Globalization;
using System.Text;

namespace RecipeVault.DataCopy;

/// <summary>How many documents of each kind, and how large. All that the output says of them.</summary>
internal sealed class Tally
{
    private readonly SortedDictionary<string, long> _counts = new(StringComparer.Ordinal);

    public long Documents { get; private set; }

    public long TextBytes { get; private set; }

    public long PictureBytes { get; private set; }

    /// <summary>Documents that will end by themselves.</summary>
    public long Ending { get; private set; }

    public void Add(CopyDocument document)
    {
        _counts[document.Kind.Name] = _counts.GetValueOrDefault(document.Kind.Name) + 1;
        Documents++;
        TextBytes += document.Body is { } body ? Encoding.UTF8.GetByteCount(body) : 0;
        PictureBytes += document.Picture?.Length ?? 0;
        Ending += document.ExpiresAt is null ? 0 : 1;
    }

    public override string ToString() => Documents == 0
        ? "nothing"
        : string.Join(", ", _counts.Select(entry => string.Create(CultureInfo.InvariantCulture, $"{entry.Key} {entry.Value}")));
}
