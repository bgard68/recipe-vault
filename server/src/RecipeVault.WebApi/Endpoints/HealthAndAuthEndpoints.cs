using Microsoft.Extensions.Options;
using RecipeVault.Application.Recipes;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>/api/health, /api/auth/status and /api/auth/me: what the frontend probes at start-up.</summary>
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
        }));

        app.MapGet("/api/auth/status", (HttpContext context, RecipeService recipes, IOptions<EntraOptions> entra) => Results.Json(new
        {
            provider = AuthenticationSetup.EntraIdentityProvider,
            entraConfigured = entra.Value.IsConfigured,
            storage = recipes.StorageBackend,
            authenticated = ClientUser.From(context.User).IsAuthenticated,
        }));

        app.MapGet("/api/auth/me", (HttpContext context, RecipeService recipes) =>
        {
            var user = ClientUser.From(context.User);
            return user.IsAuthenticated
                ? Results.Json(new { storage = recipes.StorageBackend, user })
                : ApiResults.AuthenticationRequired();
        });

        return app;
    }
}
