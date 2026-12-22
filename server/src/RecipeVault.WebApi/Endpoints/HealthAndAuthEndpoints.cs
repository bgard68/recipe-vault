using Microsoft.Extensions.Options;
using RecipeVault.Application.Recipes;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Hosting;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// /api/health, /api/auth/status and /api/auth/me: what the frontend probes at start-up. The
/// first two are anonymous; the only other anonymous endpoint is /api/shared (<see cref="SharingEndpoints"/>).
/// </summary>
internal static class HealthAndAuthEndpoints
{
    /// <summary>
    /// On <c>/api/health</c>: whether the recipe store has answered since this process started
    /// (<see cref="StoreCheckResult"/>): <c>ok</c>, <c>pending</c> or <c>failed</c>, nothing more.
    /// </summary>
    public const string StoreCheckHeader = "X-Store-Check";

    /// <summary>On <c>/api/health</c>: the commit SHA of the running build, or <c>unknown</c> (<see cref="BuildInfo"/>).</summary>
    public const string BuildHeader = "X-Build";

    public static IEndpointRouteBuilder MapHealthAndAuthEndpoints(this IEndpointRouteBuilder app)
    {
        // "ok" and 200 mean the API is up, whatever the store check found: the store check is a
        // header for the deployment to read, so clients and monitors see what they always did.
        app.MapGet("/api/health", (HttpContext context, RecipeService recipes, StoreCheckResult storeCheck) =>
        {
            context.Response.Headers[StoreCheckHeader] = storeCheck.Value;
            context.Response.Headers[BuildHeader] = BuildInfo.Commit;
            return Results.Json(new
            {
                status = "ok",
                storage = recipes.StorageBackend,
                authMode = AuthenticationSetup.EntraIdentityProvider,
                authenticated = ClientUser.From(context.User).IsAuthenticated,
            });
        }).AllowAnonymous();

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
