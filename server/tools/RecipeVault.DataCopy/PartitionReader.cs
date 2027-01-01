namespace RecipeVault.DataCopy;

/// <summary>
/// Reads one database partition by partition and holds what it reads against the database's own list, so that
/// documents lost on the way, by a page that was skipped or a query that ended early, stop the run.
/// </summary>
internal sealed class PartitionReader(IDocumentSource source, IReadOnlyDictionary<string, long> listed, TimeProvider clock)
{
    public static async Task<PartitionReader> OpenAsync(IDocumentSource source, TimeProvider clock, CancellationToken cancellationToken)
    {
        await source.CheckAsync(cancellationToken);
        return new PartitionReader(source, await source.ListPartitionsAsync(cancellationToken), clock);
    }

    public IEnumerable<string> Partitions => listed.Keys;

    public long DocumentCount => listed.Values.Sum();

    /// <summary>
    /// Shows each document that has not ended to <paramref name="visit"/>, one at a time, and returns how many
    /// had ended: PostgreSQL keeps those until they are purged, and nothing in the app reads them.
    /// </summary>
    public async Task<int> ReadAsync(string partition, Func<CopyDocument, Task> visit, CancellationToken cancellationToken)
    {
        var expected = listed.GetValueOrDefault(partition);
        if (expected == 0)
        {
            return 0;
        }

        var read = 0L;
        var ended = 0;
        await foreach (var document in source.ReadAsync(partition, cancellationToken))
        {
            read++;
            if (document.IsExpiredAt(clock.GetUtcNow()))
            {
                ended++;
            }
            else
            {
                await visit(document);
            }
        }

        // Cosmos DB deletes what has ended by itself, so fewer than listed can be right. Then a new list says so.
        if (read != expected && read != (await source.ListPartitionsAsync(cancellationToken)).GetValueOrDefault(partition))
        {
            throw new CopyException(
                $"{source.Name} did not return as many documents as it says it has. Something changes the data, or the reading is not complete.");
        }

        return ended;
    }

    /// <summary>The fingerprint of every document in the partition, by id.</summary>
    public async Task<Dictionary<string, Fingerprint>> FingerprintsAsync(string partition, CancellationToken cancellationToken)
    {
        var found = new Dictionary<string, Fingerprint>(StringComparer.Ordinal);
        await ReadAsync(
            partition,
            document =>
            {
                found[document.Id] = Fingerprint.Of(document);
                return Task.CompletedTask;
            },
            cancellationToken);
        return found;
    }
}
