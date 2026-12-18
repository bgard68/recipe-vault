using Microsoft.Extensions.Options;
using RecipeVault.Application.Recipes;
using RecipeVault.WebApi.Auth;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// /api/health, /api/auth/status and /api/auth/me: what the frontend probes at start-up. The
/// first two are the API's only anonymous endpoints.
/// </summary>
internal static class HealthAndAuthEndpoints
{
    public static IEndpointRouteBuilder MapHealthAndAuthEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/health", (HttpContext context, RecipeService recipes) => Results.Json(new
        {
            status = "ok",
            storage = recipes.StorageBackend,
            authMode = AuthenticationSetup.EntraIdentityProvider,
            authenticated = ClientUser.From(context.User).IsAuthenticated,
        })).AllowAnonymous();

        app.MapGet("/api/auth/status", (HttpContext context, RecipeService recipes, IOptions<EntraOptions> entra) => Results.Json(new
        {
            provider = AuthenticationSetup.EntraIdentityProvider,
            entraConfigured = entra.Value.IsConfigured,
            storage = recipes.StorageBackend,
            authenticated = ClientUser.From(context.User).IsAuthenticated,
        })).AllowAnonymous();

        // Sign-in required (the fallback policy): anonymous callers get the 401 before this runs.
        app.MapGet("/api/auth/me", (HttpContext context, RecipeService recipes) =>
            Results.Json(new { storage = recipes.StorageBackend, user = ClientUser.SignedIn(context.User) }));

        return app;
    }
}
