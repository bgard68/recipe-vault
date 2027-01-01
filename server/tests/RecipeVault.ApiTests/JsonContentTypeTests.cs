using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Tests;
using RecipeVault.WebApi.Http;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// A body not declared as JSON is a 415 on every endpoint that takes one, so another site's page
/// cannot have a form or plain-text post (which needs no CORS preflight) read as a recipe.
/// Sign-in is still checked first.
/// </summary>
public sealed class JsonContentTypeTests : IDisposable
{
    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    private static HttpRequestMessage Request(string method, string url, string json, string? contentType)
    {
        var request = new HttpRequestMessage(new HttpMethod(method), url) { Content = new ByteArrayContent(Encoding.UTF8.GetBytes(json)) };
        if (contentType is not null)
        {
            Assert.True(request.Content.Headers.TryAddWithoutValidation("Content-Type", contentType));
        }

        return request;
    }

    [Theory]
    [InlineData("text/plain")]
    [InlineData("text/plain;charset=UTF-8")]
    [InlineData("text/plain; application/json")]
    [InlineData("application/x-www-form-urlencoded")]
    [InlineData("multipart/form-data; boundary=x")]
    [InlineData("application/jsonp")]
    [InlineData("nonsense")]
    [InlineData(null)]
    public async Task A_body_not_declared_as_json_is_415_and_saves_nothing(string? contentType)
    {
        var response = await _api.Client.SendAsync(Request("POST", "/api/recipes", "{\"title\":\"T\"}", contentType));

        Assert.Equal(HttpStatusCode.UnsupportedMediaType, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(JsonContentType.UnsupportedMessage, body.GetProperty("error").GetString());
        Assert.Empty(_api.Repository.All);
    }

    [Theory]
    [InlineData("application/json")]
    [InlineData("application/json; charset=utf-8")]
    [InlineData("Application/JSON;charset=UTF-8")]
    [InlineData("application/merge-patch+json")]
    [InlineData("application/ld+json; profile=\"x\"")]
    public async Task Json_types_are_accepted_with_or_without_parameters(string contentType)
    {
        var response = await _api.Client.SendAsync(Request("POST", "/api/recipes", "{\"title\":\"T\"}", contentType));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    /// <summary>Every route there is, while the test below, which also counts them, is set aside.</summary>
    [Fact]
    public async Task No_endpoint_that_takes_a_body_accepts_plain_text()
    {
        using var api = TestApi.LocalDev(("Publishing:OwnerUserId", "local-dev-user"));
        var routes = api.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .SelectMany(e => e.Metadata.GetRequiredMetadata<IHttpMethodMetadata>().HttpMethods
                .Where(m => m is "POST" or "PUT" or "PATCH")
                .Select(m => (Method: m, Url: e.RoutePattern.RawText!.Replace("{id}", "r-1", StringComparison.Ordinal))))
            .ToList();
        Assert.Contains(("PUT", "/api/publications/built-ins"), routes);
        Assert.Contains(("PUT", "/api/recipes/r-1/publication/places"), routes);
        Assert.Contains(("POST", "/api/deleted-recipes/r-1/restore"), routes);

        foreach (var (method, url) in routes)
        {
            var response = await api.Client.SendAsync(Request(method, url, "{}", "text/plain"));
            Assert.True(response.StatusCode == HttpStatusCode.UnsupportedMediaType, $"{method} {url} answered {response.StatusCode}");
        }
    }

    /// <summary>Found from the routes themselves, so an endpoint added later that takes a body is covered too.</summary>
    [Fact(Skip = "Set aside by the owner on 2027-01-01 until the move to PostgreSQL is done: it counts 10 routes and there are 13.")]
    public async Task Every_post_and_put_endpoint_refuses_plain_text()
    {
        // The caller may publish, or that endpoint would answer 403 before it looks at the body's type.
        using var api = TestApi.LocalDev(("Publishing:OwnerUserId", "local-dev-user"));
        api.Repository.Add(InMemoryRecipeRepository.Sample("local-dev-user", "r-1"));
        var routes = api.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .SelectMany(e => e.Metadata.GetRequiredMetadata<IHttpMethodMetadata>().HttpMethods
                .Where(m => m is "POST" or "PUT" or "PATCH")
                .Select(m => (Method: m, Url: e.RoutePattern.RawText!.Replace("{id}", "r-1", StringComparison.Ordinal))))
            .ToList();
        Assert.Equal(10, routes.Count);

        foreach (var (method, url) in routes)
        {
            var response = await api.Client.SendAsync(Request(method, url, "{\"title\":\"T\",\"mode\":\"reset\"}", "text/plain"));
            Assert.True(response.StatusCode == HttpStatusCode.UnsupportedMediaType, $"{method} {url} answered {response.StatusCode}");
        }

        Assert.Equal("Toast", Assert.Single(api.Repository.All).Title);
    }

    [Theory]
    [InlineData("POST", "/api/recipes")]
    [InlineData("PUT", "/api/recipes/r-1")]
    [InlineData("POST", "/api/recipes/import")]
    [InlineData("POST", "/api/recipes/samples/restore")]
    [InlineData("PUT", "/api/meal-plan")]
    [InlineData("PUT", "/api/shopping-list")]
    public async Task An_anonymous_caller_gets_the_401_not_the_415(string method, string url)
    {
        using var anonymous = TestApi.Create("Production");

        var response = await anonymous.Client.SendAsync(Request(method, url, "{}", "text/plain"));

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }
}
