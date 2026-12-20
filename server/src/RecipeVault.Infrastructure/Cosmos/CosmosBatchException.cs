using System.Net;
using Microsoft.Azure.Cosmos;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// A transactional batch that Cosmos DB rejected. A failed batch is a response, not a
/// <see cref="CosmosException"/>, so this carries the status (429 throttled, 503 unavailable, ...)
/// and the server's retry hint up to the HTTP layer, which maps them like a
/// <see cref="CosmosException"/>. It is still an <see cref="InvalidOperationException"/>, as the
/// batch failure always was. The message holds the status, what was being saved and the activity
/// id only: the batch's own error text can quote the documents, i.e. user content.
/// </summary>
public sealed class CosmosBatchException : InvalidOperationException
{
    public CosmosBatchException(HttpStatusCode statusCode, TimeSpan? retryAfter, string? activityId, string what)
        : base(
            $"Cosmos DB rejected the batch for {what} with status {(int)statusCode} " +
            $"({statusCode}); nothing was saved. Activity id: {activityId}.")
    {
        StatusCode = statusCode;
        RetryAfter = retryAfter;
        ActivityId = activityId;
    }

    public HttpStatusCode StatusCode { get; }

    /// <summary>How long Cosmos DB asked the caller to wait, for a 429; otherwise usually null.</summary>
    public TimeSpan? RetryAfter { get; }

    public string? ActivityId { get; }

    /// <summary>Throws for a failed batch response; does nothing for a successful one.</summary>
    public static void ThrowIfFailed(TransactionalBatchResponse response, string what)
    {
        ArgumentNullException.ThrowIfNull(response);
        if (!response.IsSuccessStatusCode)
        {
            throw new CosmosBatchException(response.StatusCode, response.RetryAfter, response.ActivityId, what);
        }
    }
}
