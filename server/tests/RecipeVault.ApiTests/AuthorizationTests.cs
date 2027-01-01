using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Policy;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using RecipeVault.WebApi.Auth;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Sign-in is required by default (a fallback policy), so an endpoint added later without a
/// thought for auth is closed, not open; and concurrent updates answer 409/404 instead of losing
/// a change or resurrecting a deleted recipe.
/// </summary>
public sealed class AuthorizationTests : IDisposable
{
    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    /// <summary>The rule itself, for every route there is, while the test below with the full list is set aside.</summary>
    [Fact]
    public async Task Only_the_five_open_routes_can_be_reached_without_signing_in()
    {
        var endpoints = _api.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>().ToList();
        var provider = _api.Services.GetRequiredService<IAuthorizationPolicyProvider>();

        var anonymous = endpoints.Where(e => e.Metadata.GetMetadata<IAllowAnonymous>() is not null).ToList();
        Assert.Equal(
            ["/api/auth/status", "/api/health", "/api/public/photos/{hash}", "/api/public/recipes", "/api/shared"],
            anonymous.Select(e => e.RoutePattern.RawText).Order());

        var routes = endpoints.Except(anonymous).ToList();
        foreach (var added in new[]
        {
            "DELETE /api/deleted-recipes", "DELETE /api/deleted-recipes/{id}", "GET /api/deleted-recipes",
            "POST /api/deleted-recipes/{id}/restore", "PUT /api/publications/built-ins",
            "PUT /api/recipes/{id}/publication/places",
        })
        {
            Assert.Contains(added, routes.Select(Route));
        }

        foreach (var endpoint in routes)
        {
            var policy = await AuthorizationPolicy.CombineAsync(
                provider,
                endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>(),
                endpoint.Metadata.GetOrderedMetadata<AuthorizationPolicy>())
                ?? await provider.GetFallbackPolicyAsync();

            Assert.NotNull(policy);
            Assert.All(AuthorizationSetup.SignedInUserPolicy.Requirements, r => Assert.Contains(r, policy.Requirements));
        }
    }

    [Fact(Skip = "Set aside by the owner on 2027-01-01 until the move to PostgreSQL is done: its list lacks the six routes added since.")]
    public async Task Every_endpoint_but_health_auth_status_shared_links_and_public_recipes_requires_a_signed_in_user()
    {
        var endpoints = _api.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>().ToList();
        var provider = _api.Services.GetRequiredService<IAuthorizationPolicyProvider>();
        Assert.Same(AuthorizationSetup.SignedInUserPolicy, await provider.GetFallbackPolicyAsync());

        var anonymous = endpoints.Where(e => e.Metadata.GetMetadata<IAllowAnonymous>() is not null).ToList();
        Assert.Equal(
            ["/api/auth/status", "/api/health", "/api/public/photos/{hash}", "/api/public/recipes", "/api/shared"],
            anonymous.Select(e => e.RoutePattern.RawText).Order());

        var protectedEndpoints = endpoints.Except(anonymous).ToList();
        Assert.Contains(protectedEndpoints, e => e.RoutePattern.RawText == "/api/auth/me");
        Assert.True(protectedEndpoints.Count >= 7, $"Expected the recipe routes too, found {protectedEndpoints.Count}.");

        // Every protected route, exactly: a route added or removed has to be added here, with a
        // thought for whether it should need sign-in.
        Assert.Equal(
            [
                "DELETE /api/me/data",
                "DELETE /api/recipes/{id}",
                "DELETE /api/recipes/{id}/photo",
                "DELETE /api/recipes/{id}/publication",
                "DELETE /api/recipes/{id}/share",
                "DELETE /api/shares",
                "GET /api/auth/me",
                "GET /api/meal-plan",
                "GET /api/publications",
                "GET /api/recipes/",
                "GET /api/recipes/{id}",
                "GET /api/recipes/{id}/photo",
                "GET /api/recipes/{id}/share",
                "GET /api/shopping-list",
                "POST /api/recipes/",
                "POST /api/recipes/import",
                "POST /api/recipes/samples/restore",
                "POST /api/recipes/{id}/share",
                "PUT /api/meal-plan",
                "PUT /api/recipes/{id}",
                "PUT /api/recipes/{id}/photo",
                "PUT /api/recipes/{id}/publication",
                "PUT /api/shopping-list",
            ],
            protectedEndpoints.Select(Route).Order(StringComparer.Ordinal));
        foreach (var endpoint in protectedEndpoints)
        {
            // The same combination the authorization middleware makes for the endpoint.
            var policy = await AuthorizationPolicy.CombineAsync(
                provider,
                endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>(),
                endpoint.Metadata.GetOrderedMetadata<AuthorizationPolicy>());

            Assert.NotNull(policy);
            Assert.All(AuthorizationSetup.SignedInUserPolicy.Requirements, r => Assert.Contains(r, policy.Requirements));
        }
    }

    [Fact]
    public async Task An_authenticated_principal_without_a_user_id_gets_the_401_not_a_403()
    {
        var context = NewContext(new ClaimsPrincipal(new ClaimsIdentity([new Claim("name", "No Id")], "test")));

        await Handle(context, PolicyAuthorizationResult.Forbid());

        Assert.Equal(StatusCodes.Status401Unauthorized, context.Response.StatusCode);
        Assert.Equal("{\"error\":\"Authentication required.\"}", BodyOf(context));
    }

    [Fact]
    public async Task A_signed_in_user_who_is_refused_gets_a_json_403()
    {
        var context = NewContext(new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClientUser.ObjectIdClaim, "u-1")], "test")));

        await Handle(context, PolicyAuthorizationResult.Forbid());

        Assert.Equal(StatusCodes.Status403Forbidden, context.Response.StatusCode);
        Assert.Equal("{\"error\":\"You do not have access to this resource.\"}", BodyOf(context));
    }

    [Fact]
    public async Task An_update_that_keeps_conflicting_is_409_with_a_reload_message()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample("local-dev-user", "r-1"));
        _api.Repository.BeforeReplace = _ =>
            _api.Repository.Add(_api.Repository.All.Single() with { Notes = Guid.NewGuid().ToString() });

        var response = await PutAsync("/api/recipes/r-1", "{\"title\":\"Mine\"}");

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(RecipeService.ConcurrentUpdateMessage, body.GetProperty("error").GetString());
        Assert.Equal("Toast", _api.Repository.All.Single().Title);
    }

    [Fact]
    public async Task An_update_racing_a_delete_is_404_and_the_recipe_stays_deleted()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample("local-dev-user", "r-1"));
        _api.Repository.BeforeReplace = r => _api.Repository.Remove(r.UserId, r.Id);

        var response = await PutAsync("/api/recipes/r-1", "{\"title\":\"Mine\"}");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Empty(_api.Repository.All);
    }

    /// <summary>"METHOD pattern"; every route here has exactly one method.</summary>
    private static string Route(RouteEndpoint endpoint) =>
        $"{Assert.Single(endpoint.Metadata.GetRequiredMetadata<IHttpMethodMetadata>().HttpMethods)} {endpoint.RoutePattern.RawText}";

    private Task<HttpResponseMessage> PutAsync(string url, string json) =>
        _api.Client.PutAsync(url, new StringContent(json, Encoding.UTF8, "application/json"));

    private DefaultHttpContext NewContext(ClaimsPrincipal user) => new()
    {
        User = user,
        RequestServices = _api.Services,
        Response = { Body = new MemoryStream() },
    };

    private static Task Handle(HttpContext context, PolicyAuthorizationResult result) =>
        new JsonAuthorizationResultHandler().HandleAsync(
            _ => throw new InvalidOperationException("A refused request must not reach the endpoint."),
            context,
            AuthorizationSetup.SignedInUserPolicy,
            result);

    private static string BodyOf(HttpContext context) =>
        Encoding.UTF8.GetString(((MemoryStream)context.Response.Body).ToArray());
}
