using System.Net;
using Microsoft.Azure.Cosmos;

namespace RecipeVault.CosmosTests;

/// <summary>
/// Test client only: makes the first <c>failures</c> requests that <c>matches</c> selects answer
/// <c>status</c>, which the emulator cannot be made to do on demand. Every other request passes
/// through. With <c>sendFirst</c> the failing request reaches the store and commits before the
/// client is told it failed, which is what a 408 after a commit looks like.
/// <see cref="Matched"/> counts every matching request the client sent, so a test can prove the
/// handler fired: if <c>matches</c> never selects anything, the count stays 0 and the test fails.
/// </summary>
internal sealed class FailFirstRequestsHandler(Func<RequestMessage, bool> matches, HttpStatusCode status, int failures, bool sendFirst = false)
    : RequestHandler
{
    /// <summary>The header the SDK sets on every transactional batch request.</summary>
    private const string BatchRequestHeader = "x-ms-cosmos-is-batch-request";

    private int _matched;

    public int Matched => Volatile.Read(ref _matched);

    /// <summary>A transactional batch.</summary>
    public static bool IsBatch(RequestMessage request) => request.Headers[BatchRequestHeader] is not null;

    /// <summary>The point read of a user's samples marker, the first step of every seeding attempt.</summary>
    public static bool IsMarkerRead(RequestMessage request) =>
        request.Method == HttpMethod.Get
        && request.RequestUri is { } uri
        && uri.OriginalString.EndsWith("/docs/" + TestRecipes.MarkerId, StringComparison.Ordinal);

    public override async Task<ResponseMessage> SendAsync(RequestMessage request, CancellationToken cancellationToken)
    {
        if (!matches(request) || Interlocked.Increment(ref _matched) > failures)
        {
            return await base.SendAsync(request, cancellationToken);
        }

        if (sendFirst)
        {
            // The request must really succeed, or the test would not be testing a 408 after a commit.
            using var committed = await base.SendAsync(request, cancellationToken);
            committed.EnsureSuccessStatusCode();
        }

        return new ResponseMessage(status, request, $"Injected {(int)status} for a test.");
    }
}
