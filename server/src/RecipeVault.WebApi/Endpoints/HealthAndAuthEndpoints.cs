using Microsoft.Extensions.Options;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Postgres.Backup;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Hosting;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// /api/health, /api/auth/status and /api/auth/me: what the frontend probes at start-up. The
/// first two are anonymous; the only other anonymous endpoints are /api/shared (<see cref="SharingEndpoints"/>)
/// and the two under /api/public (<see cref="PublicRecipeEndpoints"/>).
/// </summary>
internal static class HealthAndAuthEndpoints
{
    /// <summary>
    /// On <c>/api/health</c>: whether the recipe store answered when it was last asked
    /// (<see cref="StoreCheckResult"/>): <c>ok</c>, <c>pending</c> or <c>failed</c>, nothing more.
    /// </summary>
    public const string StoreCheckHeader = "X-Store-Check";

    /// <summary>On <c>/api/health</c>: the commit SHA of the running build, or <c>unknown</c> (<see cref="BuildInfo"/>).</summary>
    public const string BuildHeader = "X-Build";

    /// <summary>On <c>/api/health</c>: how the app's own backups are doing (<see cref="BackupReport.ToHeader"/>).</summary>
    public const string BackupHeader = "X-Backup";

    public static IEndpointRouteBuilder MapHealthAndAuthEndpoints(this IEndpointRouteBuilder app)
    {
        // Always 200 with the storage while the API is up: the web app takes any other status for
        // "no API" and would not start signed in, and the availability test (alerts.bicep) checks
        // the API alone. "ok" is what uptime monitors look for, so it goes while the store check
        // fails, whether the store stopped answering or was never reached since start-up, and while
        // the whole app's daily limit for lists and shared links is spent, which stops them for everyone.
        // So does the limit for what is read from the database (nothing counts as read unless it is PostgreSQL).
        app.MapMethods("/api/health", [HttpMethods.Get, HttpMethods.Head], (HttpContext context, RecipeService recipes, StoreCheckResult storeCheck, DailyByteBudget budget, DatabaseTraffic traffic, BackupStatus backups, BackupHousekeeping backupHousekeeping, TimeProvider clock) =>
        {
            // Read once, so that the header and the body of one response cannot disagree.
            var storeState = storeCheck.Value;
            context.Response.Headers[StoreCheckHeader] = storeState;
            context.Response.Headers[BuildHeader] = BuildInfo.Commit;
            context.Response.Headers[BackupHeader] = backups.Current.ToHeader(clock.GetUtcNow());
            backupHousekeeping.AfterRequest();

            // No meter on the request means the budgets are off, so nothing is refused.
            var limited = (context.Features.Get<ResponseByteMeter>() is not null && budget.ListsAndSharedSpentByApp) || traffic.ListsRefused;
            return Results.Json(new
            {
                status = storeState == StoreCheckResult.Failed ? "unavailable" : limited ? "limited" : "ok",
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
        // contactEmail is left out when there is no valid address. It is given only here and with a
        // shared recipe, never to a caller who has neither a sign-in nor a working link. canPublish is
        // left out for everybody but the site's owner, so nobody else learns that there is such a thing.
        app.MapGet("/api/auth/me", (HttpContext context, RecipeService recipes, IOptionsMonitor<SharingOptions> sharing, PublishingOwner owner) =>
        {
            var user = ClientUser.SignedIn(context.User);
            return Results.Json(new
            {
                storage = recipes.StorageBackend,
                user,
                contactEmail = sharing.CurrentValue.ContactEmail,
                canPublish = owner.IsOwner(user.UserId) ? true : (bool?)null,
            });
        });

        return app;
    }
}
