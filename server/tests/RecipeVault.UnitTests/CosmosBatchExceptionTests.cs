using System.Net;
using Microsoft.Azure.Cosmos;
using RecipeVault.Infrastructure.Cosmos;
using Xunit;

namespace RecipeVault.Tests;

/// <summary>
/// A failed transactional batch keeps its real status and retry hint, so a throttled (429) or
/// unavailable (503) batch can be reported as such, and its message holds no user content.
/// </summary>
public sealed class CosmosBatchExceptionTests
{
    private sealed class FakeBatchResponse(HttpStatusCode status, TimeSpan? retryAfter, string activityId, string errorMessage)
        : TransactionalBatchResponse
    {
        public override HttpStatusCode StatusCode => status;

        public override TimeSpan? RetryAfter => retryAfter;

        public override string ActivityId => activityId;

        public override string ErrorMessage => errorMessage;

        public override bool IsSuccessStatusCode => (int)StatusCode is >= 200 and <= 299;
    }

    [Theory]
    [InlineData(HttpStatusCode.TooManyRequests)]
    [InlineData(HttpStatusCode.ServiceUnavailable)]
    [InlineData(HttpStatusCode.Conflict)]
    [InlineData(HttpStatusCode.RequestEntityTooLarge)]
    public void A_failed_batch_throws_with_its_status_retry_hint_and_activity_id(HttpStatusCode status)
    {
        using var response = new FakeBatchResponse(status, TimeSpan.FromMilliseconds(1500), "activity-1", "document 'secret title' failed");

        var error = Assert.Throws<CosmosBatchException>(() => CosmosBatchException.ThrowIfFailed(response, "the restore of 3 sample recipes"));

        Assert.Equal(status, error.StatusCode);
        Assert.Equal(TimeSpan.FromMilliseconds(1500), error.RetryAfter);
        Assert.Equal("activity-1", error.ActivityId);
        Assert.IsAssignableFrom<InvalidOperationException>(error);
        Assert.Equal(
            $"Cosmos DB rejected the batch for the restore of 3 sample recipes with status {(int)status} ({status}); " +
            "nothing was saved. Activity id: activity-1.",
            error.Message);
        Assert.DoesNotContain("secret", error.Message);
    }

    [Theory]
    [InlineData(HttpStatusCode.OK)]
    [InlineData(HttpStatusCode.Created)]
    public void A_successful_batch_does_not_throw(HttpStatusCode status)
    {
        using var response = new FakeBatchResponse(status, null, "activity-2", string.Empty);
        CosmosBatchException.ThrowIfFailed(response, "anything");
    }
}
