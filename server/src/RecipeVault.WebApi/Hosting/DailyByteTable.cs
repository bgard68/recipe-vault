namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Bytes sent today per key (a user or an address), for at most <paramref name="capacity"/> keys, so
/// callers who keep changing address cannot fill the memory. Once it is full, all new keys share one
/// count: together they get what one key would. Not thread-safe: <see cref="DailyByteBudget"/> locks.
/// </summary>
internal sealed class DailyByteTable(int capacity = DailyByteTable.DefaultCapacity)
{
    /// <summary>Far more people than a free App Service plan can serve in a day, in a few megabytes of memory.</summary>
    public const int DefaultCapacity = 10_000;

    private readonly Dictionary<string, long> _used = new(StringComparer.Ordinal);
    private long _usedByTheRest;

    public int Count => _used.Count;

    public long Used(string key) =>
        _used.TryGetValue(key, out var used) ? used
        : _used.Count < capacity ? 0
        : _usedByTheRest;

    public void Add(string key, long bytes)
    {
        if (_used.TryGetValue(key, out var used))
        {
            _used[key] = used + bytes;
        }
        else if (_used.Count < capacity)
        {
            _used.Add(key, bytes);
        }
        else
        {
            _usedByTheRest += bytes;
        }
    }

    public void Clear()
    {
        _used.Clear();
        _usedByTheRest = 0;
    }
}
