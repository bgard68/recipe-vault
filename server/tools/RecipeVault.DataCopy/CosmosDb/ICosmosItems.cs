using System.Net;

namespace RecipeVault.DataCopy.CosmosDb;

/// <summary>
/// One answer of Cosmos DB. A refusal is an answer too and not an exception, so that the pace, the retries
/// and the reading of documents can be tested without Cosmos DB.
/// </summary>
internal sealed record CosmosReply(HttpStatusCode Status, double Charge, TimeSpan? RetryAfter, string? Continuation, byte[] Content)
{
    public bool IsSuccess => (int)Status is >= 200 and < 300;
}

/// <summary>The three calls this tool makes to the container. It has none that changes or deletes a document.</summary>
internal interface ICosmosItems
{
    /// <summary>The container's own settings, as JSON.</summary>
    Task<CosmosReply> ReadSettingsAsync(CancellationToken cancellationToken);

    /// <summary>One page of a query's answer, <c>{ "Documents": [...] }</c>: in one partition, or in all when it is null.</summary>
    Task<CosmosReply> QueryAsync(string sql, string? partition, string? continuation, int maxItems, CancellationToken cancellationToken);

    /// <summary>409 when there is a document with that id.</summary>
    Task<CosmosReply> CreateAsync(string partition, byte[] document, CancellationToken cancellationToken);
}
