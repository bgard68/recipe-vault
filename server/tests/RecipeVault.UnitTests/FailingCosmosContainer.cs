using System.Globalization;
using System.Net;
using System.Text;
using Azure.Core;
using Microsoft.Azure.Cosmos;
using RecipeVault.Infrastructure.Cosmos;

namespace RecipeVault.Tests;

/// <summary>
/// A real SDK container whose every request is answered <c>status</c> before it leaves the
/// process, so a Cosmos store's handling of a failing database can be tested without one. The
/// SDK itself turns the answer into its exception, so no test has to build one.
/// <see cref="Requests"/> counts them, so a test can prove its call got that far.
/// </summary>
internal sealed class FailingCosmosContainer : IDisposable
{
    private readonly CosmosClient _client;
    private readonly AnswerHandler _handler;
    private readonly HttpClient _http = new(new AccountHandler());

    public FailingCosmosContainer(HttpStatusCode status, TimeSpan? retryAfter = null)
    {
        _handler = new AnswerHandler(status, retryAfter);
        var options = CosmosClientOptionsFactory.Create();
        options.ConnectionMode = ConnectionMode.Gateway;
        options.HttpClientFactory = () => _http;
        options.CustomHandlers.Add(_handler);
        _client = new CosmosClient(AccountHandler.Endpoint, new FakeCredential(), options);
        Container = _client.GetContainer("db", "recipes");
    }

    public Container Container { get; }

    public int Requests => _handler.Requests;

    public void Dispose()
    {
        _client.Dispose();
        _http.Dispose();
    }

    private sealed class AnswerHandler(HttpStatusCode status, TimeSpan? retryAfter) : RequestHandler
    {
        private int _requests;

        public int Requests => Volatile.Read(ref _requests);

        public override Task<ResponseMessage> SendAsync(RequestMessage request, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _requests);
            // From the status alone: given a message, the SDK makes the exception here already, without the header below.
            var response = new ResponseMessage(status);
            if (retryAfter is { } wait)
            {
                response.Headers.Set("x-ms-retry-after-ms", wait.TotalMilliseconds.ToString(CultureInfo.InvariantCulture));
            }

            return Task.FromResult(response);
        }
    }

    /// <summary>
    /// What the SDK reads before its first request: the account, and for a query or a batch also the
    /// container and its one partition range. Nothing else is served.
    /// </summary>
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

        private const string RecipesContainer = """
            {"id":"recipes","_rid":"1dsSAKnLKAA=","_self":"dbs/1dsSAA==/colls/1dsSAKnLKAA=/","partitionKey":{"paths":["/userId"],"kind":"Hash","version":2}}
            """;

        private const string PartitionRanges = """
            {"_rid":"1dsSAKnLKAA=","PartitionKeyRanges":[{"id":"0","_rid":"1dsSAKnLKAACAAAAAAAAUA==","minInclusive":"","maxExclusive":"FF"}],"_count":1}
            """;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.RequestUri?.AbsolutePath switch
            {
                "/" => Account,
                "/dbs/db/colls/recipes" => RecipesContainer,
                { } path when path.EndsWith("/pkranges", StringComparison.Ordinal) => PartitionRanges,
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

    private sealed class FakeCredential : TokenCredential
    {
        public override AccessToken GetToken(TokenRequestContext requestContext, CancellationToken cancellationToken) =>
            new("not-a-token", DateTimeOffset.UtcNow.AddHours(1));

        public override ValueTask<AccessToken> GetTokenAsync(TokenRequestContext requestContext, CancellationToken cancellationToken) =>
            ValueTask.FromResult(GetToken(requestContext, cancellationToken));
    }
}
