using System.Net;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.WebApi.Http;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// A throttled (429) or unavailable (503) recipe store keeps its status, with Retry-After on a
/// 429, instead of becoming the generic 500; a request the client abandoned is not an error.
/// </summary>
public sealed class StoreFailureTests
{
    private const string BusyBody = "{\"error\":\"The service is busy. Please try again shortly.\"}";
    private const string UnavailableBody = "{\"error\":\"The service is temporarily unavailable. Please try again shortly.\"}";

    /// <summary>A CosmosException with the server's retry hint, as the SDK reports a 429.</summary>
    private sealed class ThrottledCosmosException(HttpStatusCode status, TimeSpan? retryAfter)
        : CosmosException("Request rate is large. secret detail from a document", status, 3200, "activity-1", 1.0)
    {
        public override TimeSpan? RetryAfter { get; } = retryAfter;
    }

    public static TheoryData<Exception, string> Throttled => new()
    {
        { new ThrottledCosmosException(HttpStatusCode.TooManyRequests, TimeSpan.FromMilliseconds(1200)), "2" },
        { new ThrottledCosmosException(HttpStatusCode.TooManyRequests, TimeSpan.FromSeconds(3)), "3" },
        { new ThrottledCosmosException(HttpStatusCode.TooManyRequests, null), "1" },
        { new ThrottledCosmosException(HttpStatusCode.TooManyRequests, TimeSpan.Zero), "1" },
        { new CosmosBatchException(HttpStatusCode.TooManyRequests, TimeSpan.FromMilliseconds(10), "activity-2", "the restore of 3 sample recipes"), "1" },
        { new CosmosBatchException(HttpStatusCode.TooManyRequests, TimeSpan.FromSeconds(4.5), "activity-3", "the restore of 3 sample recipes"), "5" },
    };

    public static TheoryData<Exception> Unavailable => new()
    {
        new ThrottledCosmosException(HttpStatusCode.ServiceUnavailable, null),
        new CosmosBatchException(HttpStatusCode.ServiceUnavailable, null, "activity-4", "the samples for a new account (3 recipes)"),
        new ThrottledCosmosException(HttpStatusCode.RequestTimeout, null),
        new CosmosBatchException(HttpStatusCode.RequestTimeout, null, "activity-6", "an import of 2 new recipes"),
    };

    [Theory]
    [MemberData(nameof(Throttled))]
    public async Task A_throttled_store_is_a_429_with_retry_after_in_whole_seconds(Exception failure, string retryAfter)
    {
        using var api = TestApi.LocalDevBehindCosmosBoundary();
        api.Repository.FailWith = failure;

        var response = await api.Client.GetAsync("/api/recipes");

        Assert.Equal(HttpStatusCode.TooManyRequests, response.StatusCode);
        Assert.Equal(retryAfter, Assert.Single(response.Headers.GetValues("Retry-After")));
        Assert.StartsWith("application/json", response.Content.Headers.ContentType?.ToString());
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        Assert.Equal(BusyBody, await response.Content.ReadAsStringAsync());
        AssertLoggedAsWarningOnly(api, "429");
    }

    [Theory]
    [MemberData(nameof(Unavailable))]
    public async Task An_unavailable_store_is_a_503(Exception failure)
    {
        using var api = TestApi.LocalDevBehindCosmosBoundary();
        api.Repository.FailWith = failure;

        var response = await api.Client.GetAsync("/api/recipes");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.False(response.Headers.Contains("Retry-After"));
        Assert.StartsWith("application/json", response.Content.Headers.ContentType?.ToString());
        Assert.Equal(UnavailableBody, await response.Content.ReadAsStringAsync());
        AssertLoggedAsWarningOnly(api, "503");
    }

    /// <summary>A page reader whose every page ends with the given store token.</summary>
    private sealed class FixedTokenPages(string nextToken) : IRecipePageReader
    {
        public Task<RecipePage?> ReadPageAsync(string userId, RecipeQuery query, int limit, string? storeToken, CancellationToken cancellationToken) =>
            Task.FromResult<RecipePage?>(new RecipePage([], nextToken));
    }

    [Fact]
    public async Task A_store_token_too_long_to_hand_out_is_a_503_whose_warning_has_the_length_but_not_the_token()
    {
        var token = "TOKENTEXT" + new string('A', RecipePageToken.MaxLength);
        using var api = TestApi.LocalDevWith(s =>
        {
            s.RemoveAll<IRecipePageReader>();
            s.AddSingleton<IRecipePageReader>(new FixedTokenPages(token));
        });

        var response = await api.Client.GetAsync("/api/recipes?limit=7");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal(UnavailableBody, await response.Content.ReadAsStringAsync());
        Assert.Empty(api.ErrorLogs());
        var warning = Assert.Single(
            api.Logs.GetSnapshot(),
            r => r.Level == LogLevel.Warning && !r.Message.Contains("sign-in bypass", StringComparison.Ordinal));
        Assert.Null(warning.Exception);
        Assert.Contains(token.Length.ToString(System.Globalization.CultureInfo.InvariantCulture), warning.Message, StringComparison.Ordinal);
        Assert.Equal(token.Length.ToString(System.Globalization.CultureInfo.InvariantCulture), warning.GetStructuredStateValue("TokenLength"));
        Assert.Equal(RecipePageToken.MaxLength.ToString(System.Globalization.CultureInfo.InvariantCulture), warning.GetStructuredStateValue("MaxLength"));
        Assert.Equal("7", warning.GetStructuredStateValue("Limit"));
        Assert.DoesNotContain("TOKENTEXT", warning.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(
            warning.StructuredState ?? [],
            pair => pair.Value?.Contains("TOKENTEXT", StringComparison.Ordinal) == true);
    }

    [Theory]
    [InlineData(HttpStatusCode.InternalServerError)]
    [InlineData(HttpStatusCode.Forbidden)]
    [InlineData(HttpStatusCode.RequestEntityTooLarge)]
    public async Task Any_other_store_status_is_still_the_generic_500(HttpStatusCode status)
    {
        using var api = TestApi.LocalDevBehindCosmosBoundary();
        api.Repository.FailWith = new CosmosBatchException(status, null, "activity-5", "the restore of 3 sample recipes");

        var response = await api.Client.GetAsync("/api/recipes");

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.Equal("{\"error\":\"Internal server error.\"}", await response.Content.ReadAsStringAsync());
        Assert.Single(api.ErrorLogs());
    }

    [Fact]
    public async Task A_cancellation_the_client_did_not_cause_is_still_a_logged_500()
    {
        using var api = TestApi.LocalDev();
        var cancelled = new OperationCanceledException("store call timed out");
        api.Repository.FailWith = cancelled;

        var response = await api.Client.GetAsync("/api/recipes");

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.Same(cancelled, Assert.Single(api.ErrorLogs()).Exception);
    }

    /// <summary>
    /// The framework's exception handler middleware answers this itself, before
    /// GlobalExceptionHandler runs: 499, a Debug log, no error. This pins that behaviour.
    /// </summary>
    [Fact]
    public async Task A_request_the_client_abandoned_is_a_499_and_not_logged_as_an_error()
    {
        // Framework request logging is Warning by default; Debug here so the outcome is visible.
        using var api = TestApi.LocalDev(("Logging:LogLevel:Default", "Debug"), ("Logging:LogLevel:Microsoft.AspNetCore", "Debug"));
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        api.Repository.ListWaitsForCancellation = started;
        using var hangUp = new CancellationTokenSource();

        var request = api.Client.GetAsync("/api/recipes", hangUp.Token);
        await started.Task.WaitAsync(TimeSpan.FromSeconds(10));
        await hangUp.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => request);

        var finished = await WaitForLogAsync(api, r => r.Message.StartsWith("Request finished", StringComparison.Ordinal));
        Assert.Contains("/api/recipes - 499", finished.Message);
        var aborted = Assert.Single(api.Logs.GetSnapshot(), r => r.Message.Contains("aborted by the client", StringComparison.Ordinal));
        Assert.Equal(LogLevel.Debug, aborted.Level);
        Assert.DoesNotContain(
            api.Logs.GetSnapshot(),
            r => r.Level >= LogLevel.Warning && !r.Message.Contains("sign-in bypass", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData(null, 1)]
    [InlineData(0, 1)]
    [InlineData(-500, 1)]
    [InlineData(1, 1)]
    [InlineData(999, 1)]
    [InlineData(1000, 1)]
    [InlineData(1001, 2)]
    [InlineData(59_999, 60)]
    public void Retry_after_is_whole_seconds_rounded_up_and_never_zero(int? milliseconds, int expected)
    {
        var wait = milliseconds is { } ms ? TimeSpan.FromMilliseconds(ms) : (TimeSpan?)null;
        var failure = StoreFailure.From(AtCosmosBoundary(new CosmosBatchException(HttpStatusCode.TooManyRequests, wait, null, "x")));
        Assert.Equal(expected, failure!.Value.RetryAfterSeconds);
    }

    [Fact]
    public void Only_store_exceptions_with_429_503_or_408_are_store_failures()
    {
        Assert.Null(StoreFailure.From(null));
        Assert.Null(StoreFailure.From(new InvalidOperationException("boom")));
        Assert.Null(StoreFailure.From(AtCosmosBoundary(new ThrottledCosmosException(HttpStatusCode.NotFound, null))));
        Assert.Null(StoreFailure.From(AtCosmosBoundary(new CosmosBatchException(HttpStatusCode.Conflict, null, null, "x"))));
        Assert.Equal(429, StoreFailure.From(AtCosmosBoundary(new ThrottledCosmosException(HttpStatusCode.TooManyRequests, null)))!.Value.StatusCode);
        Assert.Equal(503, StoreFailure.From(AtCosmosBoundary(new CosmosBatchException(HttpStatusCode.ServiceUnavailable, null, null, "x")))!.Value.StatusCode);
        Assert.Equal(503, StoreFailure.From(AtCosmosBoundary(new ThrottledCosmosException(HttpStatusCode.RequestTimeout, null)))!.Value.StatusCode);
        Assert.Equal(503, StoreFailure.From(AtCosmosBoundary(new CosmosBatchException(HttpStatusCode.RequestTimeout, null, null, "x")))!.Value.StatusCode);
    }

    /// <summary>
    /// What leaves the Cosmos DB store for the HTTP layer when it throws <paramref name="thrown"/>:
    /// the translation <see cref="CosmosFailureTranslatingRecipeRepository"/> makes, or the
    /// exception itself when it is not one that is translated.
    /// </summary>
    private static Exception AtCosmosBoundary(Exception thrown) => CosmosStoreFailures.Translate(thrown) ?? thrown;

    [Fact]
    public async Task A_throttled_import_is_a_429_with_retry_after()
    {
        using var api = TestApi.LocalDevBehindCosmosBoundary();
        api.Repository.FailWith = new CosmosBatchException(HttpStatusCode.TooManyRequests, TimeSpan.FromSeconds(2), "activity-7", "an import of 2 new recipes");

        var response = await api.Client.PostAsync(
            "/api/recipes/import",
            new StringContent("""[{"title":"A"},{"title":"B"}]""", System.Text.Encoding.UTF8, "application/json"));

        Assert.Equal(HttpStatusCode.TooManyRequests, response.StatusCode);
        Assert.Equal("2", response.Headers.GetValues("Retry-After").Single());
        Assert.Equal(BusyBody, await response.Content.ReadAsStringAsync());
        Assert.Empty(api.ErrorLogs());
    }

    private static void AssertLoggedAsWarningOnly(TestApi api, string status)
    {
        Assert.Empty(api.ErrorLogs());
        // The only other warning is the startup notice that the local sign-in bypass is on.
        var warning = Assert.Single(
            api.Logs.GetSnapshot(),
            r => r.Level == LogLevel.Warning && !r.Message.Contains("sign-in bypass", StringComparison.Ordinal));
        Assert.Contains(status, warning.Message);
        Assert.Contains("/api/recipes", warning.Message);
        Assert.Null(warning.Exception);
        Assert.DoesNotContain("secret", warning.Message);
    }

    private static async Task<Microsoft.Extensions.Logging.Testing.FakeLogRecord> WaitForLogAsync(
        TestApi api, Func<Microsoft.Extensions.Logging.Testing.FakeLogRecord, bool> match)
    {
        // The server finishes the abandoned request after the client has already given up, so
        // the log entry can land a moment after the client's call returns.
        var deadline = DateTime.UtcNow.AddSeconds(10);
        while (DateTime.UtcNow < deadline)
        {
            var found = api.Logs.GetSnapshot().FirstOrDefault(match);
            if (found is not null)
            {
                return found;
            }

            await Task.Delay(20);
        }

        throw new Xunit.Sdk.XunitException(
            "Expected log entry was not written within 10 seconds. Logged: " +
            string.Join(" | ", api.Logs.GetSnapshot().Select(r => $"{r.Level} {r.Category}: {r.Message}")));
    }
}
