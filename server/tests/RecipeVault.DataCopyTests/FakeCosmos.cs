using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using RecipeVault.DataCopy.CosmosDb;

namespace RecipeVault.DataCopyTests;

/// <summary>
/// A container as Cosmos DB shows it from outside, as far as its documents say: it adds the system fields,
/// keeps numbers as doubles and texts unescaped, hides what its <c>ttl</c> has ended, answers in pages with a
/// token, some of them empty, takes no document over 2 MB, and charges by size. An imitation: what it gets
/// wrong about the real one, no test here can find.
/// </summary>
internal sealed class FakeCosmos(SkippingClock clock) : ICosmosItems
{
    private static readonly JsonSerializerOptions Unescaped = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    private readonly List<Item> _items = [];
    private int _sequence;

    /// <summary>When each call started and what it cost.</summary>
    public List<(TimeSpan Start, double Charge)> Calls { get; } = [];

    /// <summary>Asked before each call; an answer here is given instead of doing it.</summary>
    public Func<int, CosmosReply?> Refuse { get; set; } = _ => null;

    /// <summary>After this many creates, one is done and its answer lost.</summary>
    public int? LoseAnswerOfCreate { get; set; }

    /// <summary>A page that comes back without one of its documents.</summary>
    public bool LosesADocument { get; set; }

    public string Settings { get; set; } = """{ "id": "Recipes", "partitionKey": { "paths": ["/userId"], "kind": "Hash" }, "defaultTtl": -1 }""";

    public int Creates { get; private set; }

    public IEnumerable<JsonObject> Documents => _items.Where(IsLive).Select(item => JsonNode.Parse(item.Json)!.AsObject());

    public JsonObject? Find(string partition, string id) =>
        Documents.SingleOrDefault(document => (string?)document["userId"] == partition && (string?)document["id"] == id);

    /// <summary>Puts a document there as the app would, in the place of one with its id. Returns its _etag.</summary>
    public string Put(JsonObject document, TimeSpan age = default)
    {
        var partition = (string?)document["userId"];
        _items.RemoveAll(item => item.Partition == partition && item.Id == (string?)document["id"]);
        return Store(partition, document.DeepClone().AsObject(), clock.GetUtcNow() - age);
    }

    public void Remove(string partition, string id) => _items.RemoveAll(item => item.Partition == partition && item.Id == id);

    public Task<CosmosReply> ReadSettingsAsync(CancellationToken cancellationToken) =>
        AnswerAsync(1, () => Ok(1, Encoding.UTF8.GetBytes(Settings)));

    public Task<CosmosReply> QueryAsync(string sql, string? partition, string? continuation, int maxItems, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return AnswerAsync(3, () => Page(sql, partition, continuation, maxItems));
    }

    public Task<CosmosReply> CreateAsync(string partition, byte[] document, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return AnswerAsync(6 + (document.Length / 180.0), () => Create(partition, document));
    }

    private CosmosReply Page(string sql, string? partition, string? continuation, int maxItems)
    {
        if (sql != CosmosDocuments.ListQuery && sql != CosmosDocuments.PartitionQuery)
        {
            throw new InvalidOperationException("The imitation does not know this query.");
        }

        // The first page is empty and still has a next one, which Cosmos DB does when it likes.
        if (continuation is null)
        {
            return Ok(3, """{ "_rid": "x", "Documents": [], "_count": 0 }"""u8.ToArray(), "0");
        }

        var after = int.Parse(continuation, CultureInfo.InvariantCulture);
        var left = _items.Where(item => IsLive(item) && item.Sequence > after && (partition is null || item.Partition == partition)).ToList();
        var page = left.Take(maxItems).ToList();
        var shown = page.Skip(LosesADocument && sql == CosmosDocuments.PartitionQuery ? 1 : 0)
            .Select(item => sql == CosmosDocuments.PartitionQuery ? item.Json : NameOnly(item));
        var content = Encoding.UTF8.GetBytes($$"""{ "_rid": "x", "Documents": [{{string.Join(",", shown)}}], "_count": {{page.Count}} }""");
        return Ok(3 + (content.Length / 2000.0), content, left.Count > page.Count ? page[^1].Sequence.ToString(CultureInfo.InvariantCulture) : null);
    }

    private CosmosReply Create(string partition, byte[] document)
    {
        var content = JsonNode.Parse(document)!.AsObject();
        if (document.Length > CosmosDocuments.MaxDocumentBytes)
        {
            return Refusal(HttpStatusCode.RequestEntityTooLarge);
        }

        if ((string?)content["userId"] != partition || (content["ttl"] is { } ttl && ttl.GetValue<int>() < 1))
        {
            return Refusal(HttpStatusCode.BadRequest);
        }

        var id = (string)content["id"]!;
        if (_items.Any(item => item.Partition == partition && item.Id == id && IsLive(item)))
        {
            return Refusal(HttpStatusCode.Conflict);
        }

        Store(partition, content, clock.GetUtcNow());
        return ++Creates == LoseAnswerOfCreate
            ? Refusal(HttpStatusCode.RequestTimeout)
            : new CosmosReply(HttpStatusCode.Created, 6 + (document.Length / 180.0), null, null, []);
    }

    private Task<CosmosReply> AnswerAsync(double refusedCharge, Func<CosmosReply> answer)
    {
        var start = clock.GetUtcNow() - DateTimeOffset.UnixEpoch;
        var reply = Refuse(Calls.Count) is { } refusal ? refusal with { Charge = refusedCharge } : answer();
        Calls.Add((start, reply.Charge));
        return Task.FromResult(reply);
    }

    private string Store(string? partition, JsonObject document, DateTimeOffset written)
    {
        var etag = $"\"{++_sequence:x8}-0000-0300-0000-{Guid.NewGuid():N}\"";
        var stored = AsDoubles(document)!.AsObject();
        stored["_rid"] = "rid";
        stored["_self"] = "self";
        stored["_etag"] = etag;
        stored["_attachments"] = "attachments/";
        stored["_ts"] = written.ToUnixTimeSeconds();
        var ttl = (int?)document["ttl"];
        _items.Add(new Item(
            _sequence,
            partition,
            (string)stored["id"]!,
            stored.ToJsonString(Unescaped),
            ttl is null or -1 ? null : DateTimeOffset.FromUnixTimeSeconds(written.ToUnixTimeSeconds() + ttl.Value)));
        return etag;
    }

    private bool IsLive(Item item) => item.End is null || item.End > clock.GetUtcNow();

    private static string NameOnly(Item item) =>
        item.Partition is null ? "{}" : JsonSerializer.Serialize(new { userId = item.Partition }, Unescaped);

    private static JsonNode? AsDoubles(JsonNode? node) => node switch
    {
        JsonObject fields => new JsonObject(fields.Select(field => KeyValuePair.Create(field.Key, AsDoubles(field.Value)))),
        JsonArray rows => new JsonArray([.. rows.Select(AsDoubles)]),
        JsonValue value when value.GetValueKind() == JsonValueKind.Number =>
            JsonValue.Create(double.Parse(value.ToJsonString(), NumberStyles.Float, CultureInfo.InvariantCulture)),
        _ => node?.DeepClone(),
    };

    public static CosmosReply Refusal(HttpStatusCode status, TimeSpan? retryAfter = null) => new(status, 1, retryAfter, null, []);

    private static CosmosReply Ok(double charge, byte[] content, string? continuation = null) =>
        new(HttpStatusCode.OK, charge, null, continuation, content);

    private sealed record Item(int Sequence, string? Partition, string Id, string Json, DateTimeOffset? End);
}
