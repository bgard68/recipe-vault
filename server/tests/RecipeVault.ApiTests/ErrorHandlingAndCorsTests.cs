using System.Net;
using Microsoft.Extensions.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Ported from api/test/http.test.js (an unexpected error is a logged, generic 500 that leaks
/// nothing), plus CORS coming from configuration only.
/// </summary>
public sealed class ErrorHandlingAndCorsTests
{
    [Fact]
    public async Task An_unexpected_error_is_a_generic_500_and_is_logged_with_the_original_exception()
    {
        using var api = TestApi.LocalDev();
        var boom = new InvalidOperationException("secret detail at https://db.invalid/conn");
        api.Repository.FailWith = boom;

        var response = await api.Client.GetAsync("/api/recipes");

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.StartsWith("application/json", response.Content.Headers.ContentType?.ToString());
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        var text = await response.Content.ReadAsStringAsync();
        Assert.Equal("{\"error\":\"Internal server error.\"}", text);
        Assert.DoesNotContain("secret", text);

        var logged = Assert.Single(api.ErrorLogs());
        Assert.Same(boom, logged.Exception);
        Assert.Contains("/api/recipes", logged.Message);
    }

    [Fact]
    public async Task A_line_break_in_the_path_cannot_forge_a_log_line()
    {
        using var api = TestApi.LocalDev();
        api.Repository.FailWith = new InvalidOperationException("boom");

        var response = await api.Client.GetAsync("/api/recipes/x%0D%0AFAKE%20entry%E2%80%A8more");

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        var logged = Assert.Single(api.ErrorLogs());
        Assert.DoesNotContain('\r', logged.Message);
        Assert.DoesNotContain('\n', logged.Message);
        Assert.DoesNotContain('\u2028', logged.Message);
        Assert.Contains("/api/recipes/x__FAKE entry_more", logged.Message);
    }

    [Theory]
    [InlineData("a\r\nb", "a__b")]
    [InlineData("a\u0085b", "a_b")]
    [InlineData("a\u2028b\u2029c", "a_b_c")]
    [InlineData("a\u202Eb", "a_b")]
    [InlineData("a\tb\0c", "a_b_c")]
    [InlineData("/api/recipes/seed-1", "/api/recipes/seed-1")]
    [InlineData("", "")]
    [InlineData(null, "")]
    public void Log_values_lose_every_character_that_can_break_or_disguise_a_line(string? value, string expected) =>
        Assert.Equal(expected, RecipeVault.WebApi.Http.LogSafe.Text(value));

    [Fact]
    public async Task Handled_4xx_responses_are_not_logged_as_errors()
    {
        using var api = TestApi.LocalDev();

        var response = await api.Client.GetAsync("/api/recipes/missing");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Empty(api.ErrorLogs());
    }

    [Fact]
    public async Task A_configured_origin_is_allowed_and_any_other_is_not()
    {
        using var api = TestApi.HostSettings(Environments.Production, ("Cors:AllowedOrigins:0", "https://app.example.com"));

        Assert.Equal("https://app.example.com", await PreflightOrigin(api, "https://app.example.com"));
        Assert.Null(await PreflightOrigin(api, "https://evil.example.com"));
    }

    [Fact]
    public async Task The_preflight_allows_if_match_idempotency_key_and_the_delete_all_confirmation_and_no_other_extra_header()
    {
        using var api = TestApi.HostSettings(Environments.Production, ("Cors:AllowedOrigins:0", "https://app.example.com"));

        string[] expected = ["authorization", "content-type", "idempotency-key", "if-match", "x-confirm-delete-all"];
        var allowed = await PreflightAllowedHeaders(api, "PUT", "authorization,content-type,if-match,idempotency-key");
        Assert.Equal(expected, allowed.Order());

        // ASP.NET Core answers with the policy's list and leaves the refusal to the browser, so an
        // unlisted header is refused by not being in it.
        var withUnlisted = await PreflightAllowedHeaders(api, "PUT", "if-match,x-not-allowed");
        Assert.DoesNotContain("x-not-allowed", withUnlisted);
        Assert.Equal(expected, withUnlisted.Order());
    }

    [Fact]
    public async Task A_cross_origin_response_exposes_etag_and_retry_after_and_nothing_else()
    {
        using var api = TestApi.HostSettings(Environments.Production, ("Cors:AllowedOrigins:0", "https://app.example.com"));
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/health");
        request.Headers.Add("Origin", "https://app.example.com");

        var response = await api.Client.SendAsync(request);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.TryGetValues("Access-Control-Expose-Headers", out var values));
        var exposed = values.SelectMany(v => v.Split(',')).Select(v => v.Trim().ToLowerInvariant()).Order().ToArray();
        Assert.Equal(["etag", "retry-after"], exposed);
    }

    [Fact]
    public async Task No_configured_origins_means_no_cross_origin_access()
    {
        using var api = TestApi.Create(Environments.Production);
        Assert.Null(await PreflightOrigin(api, "https://app.example.com"));
    }

    [Fact]
    public void A_wildcard_origin_outside_development_stops_the_app_at_startup()
    {
        var error = Assert.Throws<InvalidOperationException>(
            () => TestApi.HostSettings(Environments.Production, ("Cors:AllowedOrigins:0", "*")).Dispose());
        Assert.Contains("Cors:AllowedOrigins", error.Message);
    }

    private static async Task<string?> PreflightOrigin(TestApi api, string origin)
    {
        using var request = new HttpRequestMessage(HttpMethod.Options, "/api/recipes");
        request.Headers.Add("Origin", origin);
        request.Headers.Add("Access-Control-Request-Method", "POST");
        request.Headers.Add("Access-Control-Request-Headers", "authorization,content-type");
        var response = await api.Client.SendAsync(request);
        return response.Headers.TryGetValues("Access-Control-Allow-Origin", out var values) ? values.Single() : null;
    }

    /// <summary>The request headers a preflight allows, lower-cased; empty when it allows none.</summary>
    private static async Task<HashSet<string>> PreflightAllowedHeaders(TestApi api, string method, string requestHeaders)
    {
        using var request = new HttpRequestMessage(HttpMethod.Options, "/api/recipes/r-1");
        request.Headers.Add("Origin", "https://app.example.com");
        request.Headers.Add("Access-Control-Request-Method", method);
        request.Headers.Add("Access-Control-Request-Headers", requestHeaders);
        var response = await api.Client.SendAsync(request);
        return response.Headers.TryGetValues("Access-Control-Allow-Headers", out var values)
            ? values.SelectMany(v => v.Split(',')).Select(v => v.Trim().ToLowerInvariant()).Where(v => v.Length > 0).ToHashSet()
            : [];
    }
}
