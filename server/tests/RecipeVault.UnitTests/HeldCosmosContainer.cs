using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Azure.Core;
using Microsoft.Azure.Cosmos;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;

namespace RecipeVault.Tests;

/// <summary>
/// A real SDK container over <c>count</c> recipes of the user "u", one to a page, that runs
/// <see cref="BeforeAnswer"/> ahead of every answer: to let time pass, or never to answer. Point
/// deletes succeed. The SDK's own requests (account, container, ranges, query plan) are answered at once.
/// </summary>
internal sealed class HeldCosmosContainer : IDisposable
{
    private readonly HttpClient _http = new(new Metadata());
    private readonly CosmosClient _client;
    private readonly Answers _answers;

    public HeldCosmosContainer(int count, TokenCredential? credential = null)
    {
        _answers = new Answers(count);
        var options = CosmosClientOptionsFactory.Create();
        options.ConnectionMode = ConnectionMode.Gateway;
        options.HttpClientFactory = () => _http;
        options.CustomHandlers.Add(_answers);
        _client = new CosmosClient(Metadata.Endpoint, credential ?? new Credential(null), options);
        Container = _client.GetContainer("db", "recipes");
    }

    public Container Container { get; }

    /// <summary>Given the number of the request, from 1.</summary>
    public Func<int, Task> BeforeAnswer
    {
        set => _answers.Before = value;
    }

    public void Dispose()
    {
        _client.Dispose();
        _http.Dispose();
    }

    /// <summary>Gives a token, or fails with <paramref name="fault"/>.</summary>
    internal sealed class Credential(Exception? fault) : TokenCredential
    {
        public override AccessToken GetToken(TokenRequestContext requestContext, CancellationToken cancellationToken) =>
            fault is null ? new("not-a-token", DateTimeOffset.UtcNow.AddHours(1)) : throw fault;

        public override ValueTask<AccessToken> GetTokenAsync(TokenRequestContext requestContext, CancellationToken cancellationToken) =>
            fault is null ? ValueTask.FromResult(GetToken(requestContext, cancellationToken)) : ValueTask.FromException<AccessToken>(fault);
    }

    private sealed class Answers(int count) : RequestHandler
    {
        /// <summary>The plan of "SELECT * ... ORDER BY c.updatedAt DESC", the only kind of query here that has one.</summary>
        private const string QueryPlan = """
            {
              "partitionedQueryExecutionInfoVersion": 2,
              "queryInfo": {
                "distinctType": "None", "groupByExpressions": [], "groupByAliases": [], "aggregates": [],
                "groupByAliasToAggregateType": {}, "orderBy": ["Descending"], "orderByExpressions": ["c.updatedAt"],
                "rewrittenQuery": "", "hasSelectValue": false
              },
              "queryRanges": [{ "min": "", "max": "FF", "isMinInclusive": true, "isMaxInclusive": false }]
            }
            """;

        private int _requests;

        public Func<int, Task> Before { get; set; } = _ => Task.CompletedTask;

        public override async Task<ResponseMessage> SendAsync(RequestMessage request, CancellationToken cancellationToken)
        {
            // On Windows the SDK works the plan out itself; elsewhere, as in CI, it asks the database. Not
            // counted, so that the requests have the same numbers on both.
            if (request.Headers["x-ms-cosmos-is-query-plan-request"] is not null)
            {
                return new ResponseMessage(HttpStatusCode.OK) { Content = Json(JsonNode.Parse(QueryPlan)!) };
            }

            await Before(Interlocked.Increment(ref _requests));
            if (request.Method == HttpMethod.Delete)
            {
                return new ResponseMessage(HttpStatusCode.NoContent);
            }

            var body = (await JsonNode.ParseAsync(request.Content, cancellationToken: cancellationToken))!;
            var index = int.TryParse(request.Headers.ContinuationToken, out var token) ? token : 0;
            // "SELECT VALUE c.id" and "SELECT VALUE c.recipeId" ask for ids alone.
            JsonNode document = ((string)body["query"]!).StartsWith("SELECT VALUE c.", StringComparison.Ordinal) ? $"r-{index}" : Recipe(index);
            var response = new ResponseMessage(HttpStatusCode.OK)
            {
                Content = Json(new JsonObject { ["_rid"] = "x", ["Documents"] = new JsonArray(document), ["_count"] = 1 }),
            };
            if (index + 1 < count)
            {
                response.Headers.Add("x-ms-continuation", $"{index + 1}");
            }

            return response;
        }

        private static JsonObject Recipe(int index)
        {
            var recipe = JsonSerializer.SerializeToNode(InMemoryRecipeRepository.Sample("u", $"r-{index}"), RecipeJson.Options)!.AsObject();
            recipe["_etag"] = "\"1\"";
            return recipe;
        }

        private static MemoryStream Json(JsonNode node) => new(Encoding.UTF8.GetBytes(node.ToJsonString()));
    }

    /// <summary>What the SDK reads about the account and the container before its first query.</summary>
    private sealed class Metadata : HttpMessageHandler
    {
        public const string Endpoint = "https://cosmos.invalid/";

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var path = request.RequestUri!.AbsolutePath;
            var body = path switch
            {
                "/" => $$"""
                    {"id":"fake","writableLocations":[{"name":"L","databaseAccountEndpoint":"{{Endpoint}}"}],
                    "readableLocations":[{"name":"L","databaseAccountEndpoint":"{{Endpoint}}"}],
                    "userConsistencyPolicy":{"defaultConsistencyLevel":"Session"},"queryEngineConfiguration":"{\"maxSqlQueryInputLength\":262144}"}
                    """,
                "/dbs/db/colls/recipes" => """
                    {"id":"recipes","_rid":"1dsSAKnLKAA=","_self":"dbs/1dsSAA==/colls/1dsSAKnLKAA=/","partitionKey":{"paths":["/userId"],"kind":"Hash","version":2}}
                    """,
                _ when path.EndsWith("/pkranges", StringComparison.Ordinal) => """
                    {"_rid":"1dsSAKnLKAA=","PartitionKeyRanges":[{"id":"0","_rid":"1dsSAKnLKAACAAAAAAAAUA==","minInclusive":"","maxExclusive":"FF"}],"_count":1}
                    """,
                _ => throw new InvalidOperationException($"Not served by this fake: {request.Method} {request.RequestUri}"),
            };

            // The SDK reads the ranges until it is told that nothing changed since the last answer.
            var response = request.Headers.IfNoneMatch.Count > 0
                ? new HttpResponseMessage(HttpStatusCode.NotModified)
                : new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
            response.RequestMessage = request;
            response.Headers.TryAddWithoutValidation("ETag", "\"1\"");
            return Task.FromResult(response);
        }
    }
}
