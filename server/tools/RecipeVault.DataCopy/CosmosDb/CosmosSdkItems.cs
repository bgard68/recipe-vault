using System.Globalization;
using System.Net;
using Azure.Core;
using Microsoft.Azure.Cosmos;
using RecipeVault.Infrastructure.Cosmos;

namespace RecipeVault.DataCopy.CosmosDb;

/// <summary>
/// The calls through the Cosmos DB SDK, and nothing else: this is the one part that no test runs, because it
/// needs a real Cosmos DB. Signs in with Entra ID, as the app does; there is no key.
/// </summary>
internal sealed class CosmosSdkItems : ICosmosItems, IDisposable
{
    private const string RetryAfterHeader = "x-ms-retry-after-ms";

    private readonly CosmosClient _client;
    private readonly Container _container;

    public CosmosSdkItems(Uri endpoint, string database, string container, TokenCredential credential)
    {
        var options = CosmosClientOptionsFactory.Create();

        // CosmosCalls waits and tries again, so that what a refused call cost is counted in the pace.
        options.MaxRetryAttemptsOnRateLimitedRequests = 0;
        _client = new CosmosClient(endpoint.AbsoluteUri, credential, options);
        _container = _client.GetContainer(database, container);
    }

    public Task<CosmosReply> ReadSettingsAsync(CancellationToken cancellationToken) =>
        ReplyAsync(() => _container.ReadContainerStreamAsync(cancellationToken: cancellationToken), cancellationToken);

    public Task<CosmosReply> QueryAsync(
        string sql, string? partition, string? continuation, int maxItems, CancellationToken cancellationToken) =>
        ReplyAsync(
            async () =>
            {
                // A new iterator for each page, from the token of the one before, so a refused page can be asked for again.
                using var pages = _container.GetItemQueryStreamIterator(
                    new QueryDefinition(sql),
                    continuation,
                    new QueryRequestOptions
                    {
                        PartitionKey = partition is null ? null : new PartitionKey(partition),
                        MaxItemCount = maxItems,
                        MaxConcurrency = 1,
                    });
                return await pages.ReadNextAsync(cancellationToken);
            },
            cancellationToken);

    public Task<CosmosReply> CreateAsync(string partition, byte[] document, CancellationToken cancellationToken) =>
        ReplyAsync(
            async () =>
            {
                using var body = new MemoryStream(document, writable: false);
                return await _container.CreateItemStreamAsync(
                    body,
                    new PartitionKey(partition),
                    new ItemRequestOptions { EnableContentResponseOnWrite = false },
                    cancellationToken);
            },
            cancellationToken);

    public void Dispose() => _client.Dispose();

    private static async Task<CosmosReply> ReplyAsync(Func<Task<ResponseMessage>> call, CancellationToken cancellationToken)
    {
        try
        {
            using var response = await call();
            using var content = new MemoryStream();
            if (response.IsSuccessStatusCode && response.Content is not null)
            {
                await response.Content.CopyToAsync(content, cancellationToken);
            }

            return new CosmosReply(
                response.StatusCode, response.Headers.RequestCharge, RetryAfter(response.Headers), response.ContinuationToken, content.ToArray());
        }
        catch (CosmosException error)
        {
            // Not swallowed: the status is the answer, and whoever asked decides on it. The text can quote a document.
            return new CosmosReply(error.StatusCode, error.RequestCharge, error.RetryAfter, null, []);
        }
        catch (HttpRequestException)
        {
            // Not swallowed: the account could not be reached, which is the same to the caller as 503 from it.
            return new CosmosReply(HttpStatusCode.ServiceUnavailable, 0, null, null, []);
        }
    }

    private static TimeSpan? RetryAfter(Headers headers) =>
        headers.TryGetValue(RetryAfterHeader, out var text)
        && double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var milliseconds)
            ? TimeSpan.FromMilliseconds(milliseconds)
            : null;
}
