using System.Net;
using System.Runtime.CompilerServices;
using System.Text.Json;

namespace RecipeVault.DataCopy.CosmosDb;

/// <summary>The app's container in Cosmos DB, as a source or a target.</summary>
internal sealed class CosmosDocuments(ICosmosItems items, TimeProvider clock) : IDocumentTarget
{
    /// <summary>Largest document Cosmos DB takes.</summary>
    public const int MaxDocumentBytes = 2 * 1024 * 1024;

    /// <summary>Documents in one page. Few, because some are pictures and one page is paid for at once.</summary>
    public const int PageSize = 20;

    /// <summary>Names in one page of the list of partitions.</summary>
    public const int ListPageSize = 100;

    /// <summary>Every document, one name each, so that one without a partition is seen too: it has no <c>userId</c> in the answer.</summary>
    internal const string ListQuery = "SELECT c.userId FROM c";

    internal const string PartitionQuery = "SELECT * FROM c";

    private readonly CosmosCalls _calls = new(clock);

    public string Name => "Cosmos DB";

    public bool KeepsVersions => false;

    /// <summary>A slow call, and a clock here that is not quite Azure's.</summary>
    public TimeSpan ExpirySlack => TimeSpan.FromMinutes(2);

    /// <summary>A container without <c>defaultTtl: -1</c> ends nothing, or everything; one with another partition key is not the app's.</summary>
    public async Task CheckAsync(CancellationToken cancellationToken)
    {
        var (reply, _) = await _calls.RunAsync(() => items.ReadSettingsAsync(cancellationToken), cancellationToken);
        using var settings = Parse(reply);
        var root = settings.RootElement;
        if (!root.TryGetProperty("partitionKey", out var key) || !key.TryGetProperty("paths", out var paths)
            || paths.GetArrayLength() != 1 || paths[0].GetString() != "/userId")
        {
            throw new CopyException("The Cosmos DB container is not partitioned by /userId, so it is not the app's.");
        }

        if (!root.TryGetProperty("defaultTtl", out var ttl) || ttl.GetInt32() != -1)
        {
            throw new CopyException("The Cosmos DB container does not have defaultTtl -1, so documents would not end when they should.");
        }
    }

    public async Task<IReadOnlyDictionary<string, long>> ListPartitionsAsync(CancellationToken cancellationToken)
    {
        var partitions = new Dictionary<string, long>(StringComparer.Ordinal);
        await foreach (var item in QueryAsync(ListQuery, partition: null, ListPageSize, cancellationToken))
        {
            var name = StoredJson.TextOf(item, "userId")
                ?? throw new CopyException("There is a document without a partition (userId). Nothing is left out silently, so the run stops.");
            partitions[name] = partitions.GetValueOrDefault(name) + 1;
        }

        return partitions;
    }

    public async IAsyncEnumerable<CopyDocument> ReadAsync(string partition, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await foreach (var item in QueryAsync(PartitionQuery, partition, PageSize, cancellationToken))
        {
            yield return CosmosForm.Read(partition, item);
        }
    }

    public string? WhyNot(CopyDocument document)
    {
        if (document.Id.Length is 0 or > 1023 || document.Id.AsSpan().IndexOfAny("/\\?#") >= 0)
        {
            return "has an id Cosmos DB does not take";
        }

        return CosmosForm.Write(document, clock.GetUtcNow()).Length > MaxDocumentBytes ? "is larger than the 2 MB Cosmos DB takes" : null;
    }

    public async Task InsertAsync(CopyDocument document, CancellationToken cancellationToken)
    {
        var (reply, mayBeDone) = await _calls.RunAsync(
            () => items.CreateAsync(document.Partition, CosmosForm.Write(document, clock.GetUtcNow()), cancellationToken), cancellationToken);

        // After an attempt whose answer was lost, the document in the way is this one. The comparison proves it.
        if (reply.Status == HttpStatusCode.Conflict && mayBeDone)
        {
            return;
        }

        if (reply.Status == HttpStatusCode.Conflict)
        {
            throw new CopyException($"A document ({document.Kind.Name}) appeared in Cosmos DB during the copy. Something else writes to it.");
        }

        RequireSuccess(reply);
    }

    private async IAsyncEnumerable<JsonElement> QueryAsync(
        string sql, string? partition, int pageSize, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        string? continuation = null;
        do
        {
            var from = continuation;
            var (reply, _) = await _calls.RunAsync(() => items.QueryAsync(sql, partition, from, pageSize, cancellationToken), cancellationToken);
            using var page = Parse(reply);
            foreach (var item in page.RootElement.GetProperty("Documents").EnumerateArray())
            {
                yield return item;
            }

            continuation = reply.Continuation;
        }
        while (continuation is not null);
    }

    private static JsonDocument Parse(CosmosReply reply)
    {
        RequireSuccess(reply);
        return JsonDocument.Parse(reply.Content);
    }

    private static void RequireSuccess(CosmosReply reply)
    {
        if (!reply.IsSuccess)
        {
            throw new CopyException(reply.Status switch
            {
                HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden =>
                    $"Cosmos DB refused the sign-in or the right to do this ({(int)reply.Status}).",
                HttpStatusCode.NotFound => "Cosmos DB has no such database or container (404).",
                _ => $"Cosmos DB answered {(int)reply.Status}.",
            });
        }
    }
}
