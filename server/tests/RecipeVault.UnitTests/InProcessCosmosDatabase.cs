using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Azure.Core;
using Microsoft.Azure.Cosmos;
using RecipeVault.Infrastructure.Cosmos;

namespace RecipeVault.Tests;

/// <summary>
/// A real SDK container over documents kept in this process, so the Cosmos DB stores' own code runs
/// without an emulator: point reads, creates, upserts, conditional replaces and deletes, counts, and
/// the queries for a user's recipes in no set order, and batches of deletes (<see cref="CosmosBatchWire"/>).
/// A document comes back with the system properties Cosmos DB adds. Other batches and queries with
/// ORDER BY are refused: they need the real thing.
/// </summary>
internal sealed class InProcessCosmosDatabase : IDisposable
{
    private readonly HttpClient _http = new(new AccountHandler());
    private readonly CosmosClient _client;
    private readonly DocumentHandler _documents = new();

    public InProcessCosmosDatabase()
    {
        var options = CosmosClientOptionsFactory.Create();
        options.ConnectionMode = ConnectionMode.Gateway;
        options.HttpClientFactory = () => _http;
        options.CustomHandlers.Add(_documents);
        _client = new CosmosClient(AccountHandler.Endpoint, new FakeCredential(), options);
        Container = _client.GetContainer("db", "recipes");
    }

    public Container Container { get; }

    /// <summary>Runs ahead of the answer to every request, given its method: to hold one back.</summary>
    public Func<HttpMethod, Task> BeforeAnswer
    {
        set => _documents.Before = value;
    }

    /// <summary>Stores the document as given, whatever was there.</summary>
    public void Put(JsonObject document) => _documents.Put((string)document["userId"]!, document);

    /// <summary>The document as stored, without the system properties.</summary>
    public JsonObject? Find(string partition, string id) => _documents.Find(partition, id);

    /// <summary>Every document of the partition with this <c>docType</c>, without the system properties.</summary>
    public IReadOnlyList<JsonObject> OfType(string partition, string docType) => _documents.OfType(partition, docType);

    public void Dispose()
    {
        _client.Dispose();
        _http.Dispose();
    }

    private sealed class DocumentHandler : RequestHandler
    {
        private readonly Lock _gate = new();
        private readonly Dictionary<(string Partition, string Id), (JsonObject Document, string ETag)> _stored = [];
        private int _writes;

        public Func<HttpMethod, Task> Before { get; set; } = _ => Task.CompletedTask;

        public void Put(string partition, JsonObject document)
        {
            lock (_gate)
            {
                Write(partition, document);
            }
        }

        public JsonObject? Find(string partition, string id)
        {
            lock (_gate)
            {
                return _stored.TryGetValue((partition, id), out var found) ? found.Document.DeepClone().AsObject() : null;
            }
        }

        public IReadOnlyList<JsonObject> OfType(string partition, string docType)
        {
            lock (_gate)
            {
                return _stored
                    .Where(s => s.Key.Partition == partition && (string?)s.Value.Document["docType"] == docType)
                    .Select(s => s.Value.Document.DeepClone().AsObject())
                    .ToList();
            }
        }

        public override async Task<ResponseMessage> SendAsync(RequestMessage request, CancellationToken cancellationToken)
        {
            await Before(request.Method);
            var partition = JsonSerializer.Deserialize<string[]>(request.Headers["x-ms-documentdb-partitionkey"])![0];
            var path = request.RequestUri.OriginalString.Split('/');
            var id = path[^2] == "docs" ? Uri.UnescapeDataString(path[^1]) : null;
            if (request.Headers["x-ms-cosmos-is-batch-request"] is not null)
            {
                return await DeleteBatchAsync(partition, await CosmosBatchWire.ReadDeletesAsync(request.Content));
            }

            var body = request.Content is null ? null : await JsonNode.ParseAsync(request.Content, cancellationToken: cancellationToken);
            lock (_gate)
            {
                return (request.Method.Method, id) switch
                {
                    ("POST", null) when body!["query"] is { } query => Query(partition, (string)query!, body["parameters"]),
                    ("POST", null) => Create(partition, body!.AsObject(), upsert: request.Headers["x-ms-documentdb-is-upsert"] is not null),
                    ("GET", { } found) => Read(partition, found),
                    ("PUT", { } replaced) => Change(request, partition, replaced, body!.AsObject()),
                    ("DELETE", { } deleted) => Change(request, partition, deleted, null),
                    _ => throw new NotSupportedException($"Not served by this fake: {request.Method} {request.RequestUri}"),
                };
            }
        }

        private string Write(string partition, JsonObject document)
        {
            var etag = $"\"{++_writes}\"";
            _stored[(partition, (string)document["id"]!)] = (document.DeepClone().AsObject(), etag);
            return etag;
        }

        private static JsonObject WithSystemProperties(JsonObject document, string etag)
        {
            var served = document.DeepClone().AsObject();
            served["_rid"] = "1dsSAKnLKAABAAAAAAAAAA==";
            served["_self"] = "dbs/1dsSAA==/colls/1dsSAKnLKAA=/docs/1dsSAKnLKAABAAAAAAAAAA==/";
            served["_etag"] = etag;
            served["_attachments"] = "attachments/";
            served["_ts"] = 1735689600;
            return served;
        }

        private ResponseMessage Read(string partition, string id) =>
            _stored.TryGetValue((partition, id), out var found)
                ? Answer(HttpStatusCode.OK, WithSystemProperties(found.Document, found.ETag), found.ETag)
                : Answer(HttpStatusCode.NotFound);

        private ResponseMessage Create(string partition, JsonObject document, bool upsert)
        {
            if (!upsert && _stored.ContainsKey((partition, (string)document["id"]!)))
            {
                return Answer(HttpStatusCode.Conflict);
            }

            RefuseSystemProperties(document);
            var etag = Write(partition, document);
            return Answer(HttpStatusCode.Created, WithSystemProperties(document, etag), etag);
        }

        /// <summary>A replace, or a delete without a <paramref name="document"/>; conditional when the request has <c>If-Match</c>.</summary>
        private ResponseMessage Change(RequestMessage request, string partition, string id, JsonObject? document)
        {
            if (!_stored.TryGetValue((partition, id), out var found))
            {
                return Answer(HttpStatusCode.NotFound);
            }

            if (request.Headers["If-Match"] is { } expected && expected != found.ETag)
            {
                return Answer(HttpStatusCode.PreconditionFailed);
            }

            if (document is null)
            {
                _stored.Remove((partition, id));
                return Answer(HttpStatusCode.NoContent);
            }

            RefuseSystemProperties(document);
            var etag = Write(partition, document);
            return Answer(HttpStatusCode.OK, WithSystemProperties(document, etag), etag);
        }

        /// <summary>All of them or none. As Cosmos DB answers: the first that fails says why, the others "failed dependency".</summary>
        private async Task<ResponseMessage> DeleteBatchAsync(string partition, IReadOnlyList<CosmosBatchWire.Delete> deletes)
        {
            List<HttpStatusCode> results;
            int failed;
            lock (_gate)
            {
                results = deletes.Select(delete => !_stored.TryGetValue((partition, delete.Id), out var found) ? HttpStatusCode.NotFound
                    : delete.IfMatch is { } expected && expected != found.ETag ? HttpStatusCode.PreconditionFailed
                    : HttpStatusCode.NoContent).ToList();
                failed = results.FindIndex(status => status != HttpStatusCode.NoContent);
                if (failed < 0)
                {
                    foreach (var delete in deletes)
                    {
                        _stored.Remove((partition, delete.Id));
                    }
                }
            }

            return new ResponseMessage(failed < 0 ? HttpStatusCode.OK : HttpStatusCode.MultiStatus)
            {
                Content = await CosmosBatchWire.WriteResultsAsync(
                    results.Select((status, index) => failed < 0 || index == failed ? status : HttpStatusCode.FailedDependency).ToList()),
            };
        }

        /// <summary>The app never sends back what Cosmos DB added: it would count in the size of the document.</summary>
        private static void RefuseSystemProperties(JsonObject document)
        {
            if (document.Select(p => p.Key).FirstOrDefault(name => name.StartsWith('_')) is { } name)
            {
                throw new InvalidOperationException($"The system property {name} was sent back to the database.");
            }
        }

        private ResponseMessage Query(string partition, string query, JsonNode? parameters)
        {
            if (query.Contains("ORDER BY", StringComparison.Ordinal))
            {
                throw new NotSupportedException($"Not served by this fake: {query}");
            }

            var values = (parameters?.AsArray() ?? []).ToDictionary(p => (string)p!["name"]!, p => p!["value"]);
            var ids = values.GetValueOrDefault("@ids")?.AsArray().Select(id => (string)id!).ToHashSet(StringComparer.Ordinal);
            var docType = (string?)values.GetValueOrDefault("@docType");
            var matching = _stored
                .Where(s => s.Key.Partition == partition
                    && (string?)s.Value.Document["docType"] == docType
                    && ids?.Contains(s.Key.Id) != false)
                .Select(s => WithSystemProperties(s.Value.Document, s.Value.ETag))
                .ToList();
            JsonNode?[] documents = query.StartsWith("SELECT VALUE COUNT(1)", StringComparison.Ordinal) ? [matching.Count]
                : query.StartsWith("SELECT VALUE c.recipeId", StringComparison.Ordinal) ? matching.Select(d => d["recipeId"]?.DeepClone()).ToArray()
                : query.StartsWith("SELECT * ", StringComparison.Ordinal) ? [.. matching]
                : throw new NotSupportedException($"Not served by this fake: {query}");
            return Answer(HttpStatusCode.OK, new JsonObject { ["_rid"] = "x", ["Documents"] = new JsonArray(documents), ["_count"] = documents.Length });
        }

        private static ResponseMessage Answer(HttpStatusCode status, JsonObject? body = null, string? etag = null)
        {
            var response = new ResponseMessage(status);
            if (body is not null)
            {
                response.Content = new MemoryStream(Encoding.UTF8.GetBytes(body.ToJsonString()));
            }

            if (etag is not null)
            {
                response.Headers.Set("etag", etag);
            }

            return response;
        }
    }

    /// <summary>What the SDK reads about the account and the container before its first query.</summary>
    private sealed class AccountHandler : HttpMessageHandler
    {
        public const string Endpoint = "https://cosmos.invalid/";

        private const string Account = $$"""
            {
              "id": "fake",
              "writableLocations": [{ "name": "Local", "databaseAccountEndpoint": "{{Endpoint}}" }],
              "readableLocations": [{ "name": "Local", "databaseAccountEndpoint": "{{Endpoint}}" }],
              "userConsistencyPolicy": { "defaultConsistencyLevel": "Session" },
              "queryEngineConfiguration": "{\"maxSqlQueryInputLength\":262144}"
            }
            """;

        private const string Recipes = """
            {
              "id": "recipes",
              "_rid": "1dsSAKnLKAA=",
              "_self": "dbs/1dsSAA==/colls/1dsSAKnLKAA=/",
              "partitionKey": { "paths": ["/userId"], "kind": "Hash", "version": 2 }
            }
            """;

        private const string Ranges = """
            {
              "_rid": "1dsSAKnLKAA=",
              "PartitionKeyRanges": [{ "id": "0", "_rid": "1dsSAKnLKAACAAAAAAAAUA==", "minInclusive": "", "maxExclusive": "FF" }],
              "_count": 1
            }
            """;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var path = request.RequestUri!.AbsolutePath;
            var body = path == "/" ? Account
                : path.EndsWith("/pkranges", StringComparison.Ordinal) ? Ranges
                : path == "/dbs/db/colls/recipes" ? Recipes
                : throw new InvalidOperationException($"Not served by this fake: {request.Method} {request.RequestUri}");

            // The SDK reads the ranges until it is told that nothing changed since the last answer.
            var response = request.Headers.IfNoneMatch.Count > 0
                ? new HttpResponseMessage(HttpStatusCode.NotModified)
                : new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
            response.RequestMessage = request;
            response.Headers.TryAddWithoutValidation("ETag", "\"1\"");
            return Task.FromResult(response);
        }
    }

    private sealed class FakeCredential : TokenCredential
    {
        public override AccessToken GetToken(TokenRequestContext requestContext, CancellationToken cancellationToken) =>
            new("not-a-token", DateTimeOffset.UtcNow.AddHours(1));

        public override ValueTask<AccessToken> GetTokenAsync(TokenRequestContext requestContext, CancellationToken cancellationToken) =>
            ValueTask.FromResult(GetToken(requestContext, cancellationToken));
    }
}
