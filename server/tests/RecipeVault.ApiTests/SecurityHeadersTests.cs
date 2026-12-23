using System.Net;
using System.Text;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary><c>X-Content-Type-Options: nosniff</c> on every response, whichever part of the API wrote it.</summary>
public sealed class SecurityHeadersTests
{
    private static async Task AssertNoSniff(HttpStatusCode expected, Task<HttpResponseMessage> sending)
    {
        using var response = await sending;
        Assert.Equal(expected, response.StatusCode);
        Assert.Equal("nosniff", Assert.Single(response.Headers.GetValues("X-Content-Type-Options")));
    }

    [Fact]
    public async Task Answers_and_refusals_carry_it()
    {
        using var api = TestApi.LocalDev();

        await AssertNoSniff(HttpStatusCode.OK, api.Client.GetAsync("/api/recipes"));
        await AssertNoSniff(HttpStatusCode.NoContent, api.Client.DeleteAsync("/api/recipes/r-1/share"));
        await AssertNoSniff(HttpStatusCode.NotFound, api.Client.GetAsync("/api/recipes/none"));
        await AssertNoSniff(HttpStatusCode.NotFound, api.Client.GetAsync("/no-such-page"));
        await AssertNoSniff(
            HttpStatusCode.UnsupportedMediaType,
            api.Client.PostAsync("/api/recipes", new StringContent("<b>x</b>", Encoding.UTF8, "text/html")));
    }

    [Fact]
    public async Task The_401_of_an_anonymous_caller_carries_it()
    {
        using var api = TestApi.Create("Production");

        await AssertNoSniff(HttpStatusCode.Unauthorized, api.Client.GetAsync("/api/recipes"));
    }

    /// <summary>The exception handler clears the headers set so far before it writes its answer.</summary>
    [Fact]
    public async Task An_unexpected_error_carries_it()
    {
        using var api = TestApi.LocalDev();
        api.Repository.FailWith = new InvalidOperationException("Simulated.");

        await AssertNoSniff(HttpStatusCode.InternalServerError, api.Client.GetAsync("/api/recipes"));
    }

    [Fact]
    public async Task The_rate_limiters_429_carries_it()
    {
        using var api = TestApi.LocalDev(("RateLimiting:PermitsPerMinute", "1"));

        await AssertNoSniff(HttpStatusCode.OK, api.Client.GetAsync("/api/recipes"));
        await AssertNoSniff(HttpStatusCode.TooManyRequests, api.Client.GetAsync("/api/recipes"));
    }
}
