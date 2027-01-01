using RecipeVault.Application.Publishing;
using RecipeVault.Application.Sharing;

namespace RecipeVault.DataCopy;

/// <summary>
/// What the output calls each partition: "user 1", "link 1", "public recipes". The numbers follow the order
/// of the names, so they are the same in every run over the same data, and say nothing about anybody.
/// </summary>
internal sealed class PartitionNames
{
    private readonly Dictionary<string, string> _labels = new(StringComparer.Ordinal);

    public PartitionNames(IEnumerable<string> partitions)
    {
        foreach (var partition in partitions.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal))
        {
            _labels.Add(partition, LabelFor(partition));
        }
    }

    public int Users { get; private set; }

    public int Links { get; private set; }

    /// <summary>All of them, always in the same order.</summary>
    public IEnumerable<string> InOrder => _labels.Keys.Order(StringComparer.Ordinal);

    public string this[string partition] => _labels[partition];

    private string LabelFor(string partition)
    {
        if (partition == Publication.Partition)
        {
            return "public recipes";
        }

        return ShareLookup.IsPartitionName(partition) ? $"link {++Links}" : $"user {++Users}";
    }
}
