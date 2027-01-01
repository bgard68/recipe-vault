using System.Globalization;

namespace RecipeVault.DataCopy;

internal enum Difference
{
    MissingInTarget,
    OnlyInTarget,
    UnreadableInSource,
    UnreadableInTarget,
    OtherKind,
    OtherContent,
    OtherPicture,
    OtherVersion,
    OtherEnd,
}

/// <summary>Holds the documents of a source against those of a target, and counts what differs.</summary>
internal sealed class Comparison(IDocumentTarget target, TimeProvider clock)
{
    private readonly SortedDictionary<(string Partition, string Kind, Difference Difference), int> _found = [];

    public int Total => _found.Values.Sum();

    public int Same { get; private set; }

    /// <summary>Documents that are in only one of the two because their time ended during the run.</summary>
    public int EndedMeanwhile { get; private set; }

    /// <summary>"user 2: 1 recipe has other content", most of them in the order of the partitions' names.</summary>
    public IEnumerable<string> Lines => _found.Select(entry => string.Create(
        CultureInfo.InvariantCulture, $"{entry.Key.Partition}: {entry.Key.Kind}, {Describe(entry.Key.Difference)}: {entry.Value}"));

    /// <param name="partition">What the output calls the partition.</param>
    /// <param name="source">By id.</param>
    /// <param name="stored">The target's, by id.</param>
    /// <param name="mayBeMissing">For a copy that was stopped: what is not there yet is no difference.</param>
    public void Add(
        string partition, Dictionary<string, Fingerprint> source, Dictionary<string, Fingerprint> stored, bool mayBeMissing = false)
    {
        foreach (var (id, expected) in source)
        {
            if (!expected.IsReadable)
            {
                Count(partition, expected, Difference.UnreadableInSource);
            }
            else if (stored.TryGetValue(id, out var actual))
            {
                Compare(partition, expected, actual);
            }
            else if (HasJustEnded(expected))
            {
                EndedMeanwhile++;
            }
            else if (!mayBeMissing)
            {
                Count(partition, expected, Difference.MissingInTarget);
            }
        }

        foreach (var (_, extra) in stored.Where(entry => !source.ContainsKey(entry.Key)))
        {
            if (HasJustEnded(extra))
            {
                EndedMeanwhile++;
            }
            else
            {
                Count(partition, extra, Difference.OnlyInTarget);
            }
        }
    }

    private void Compare(string partition, Fingerprint expected, Fingerprint actual)
    {
        if (!actual.IsReadable)
        {
            Count(partition, expected, Difference.UnreadableInTarget);
            return;
        }

        var before = Total;
        CountIf(expected.Kind != actual.Kind, Difference.OtherKind);
        CountIf(expected.Content != actual.Content, Difference.OtherContent);
        CountIf(expected.Picture != actual.Picture, Difference.OtherPicture);
        CountIf(target.KeepsVersions && expected.Version != actual.Version, Difference.OtherVersion);
        CountIf(!EndTogether(expected.ExpiresAt, actual.ExpiresAt), Difference.OtherEnd);
        Same += Total == before ? 1 : 0;

        void CountIf(bool differs, Difference difference)
        {
            if (differs)
            {
                Count(partition, expected, difference);
            }
        }
    }

    private bool EndTogether(DateTimeOffset? expected, DateTimeOffset? actual) =>
        expected is { } one && actual is { } other ? (one - other).Duration() <= target.ExpirySlack : expected is null && actual is null;

    private bool HasJustEnded(Fingerprint document) => document.ExpiresAt <= clock.GetUtcNow() + target.ExpirySlack;

    private void Count(string partition, Fingerprint document, Difference difference)
    {
        var key = (partition, document.Kind.Name, difference);
        _found[key] = _found.GetValueOrDefault(key) + 1;
    }

    private static string Describe(Difference difference) => difference switch
    {
        Difference.MissingInTarget => "missing in the target",
        Difference.OnlyInTarget => "only in the target",
        Difference.UnreadableInSource => "cannot be read in the source",
        Difference.UnreadableInTarget => "cannot be read in the target",
        Difference.OtherKind => "of another kind in the target",
        Difference.OtherContent => "other content",
        Difference.OtherPicture => "other picture",
        Difference.OtherVersion => "other version",
        Difference.OtherEnd => "ends at another time",
        _ => throw new ArgumentOutOfRangeException(nameof(difference)),
    };
}
