using RecipeVault.Application.Account;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>/api/me/...: the signed-in user's own account data. Every route requires a user.</summary>
internal static class AccountEndpoints
{
    /// <summary>The header a delete-all must carry, so no stray or replayed DELETE can wipe an account.</summary>
    public const string ConfirmHeader = "X-Confirm-Delete-All";

    /// <summary>The one value <see cref="ConfirmHeader"/> accepts (exact, case-sensitive).</summary>
    public const string ConfirmValue = "delete-all-my-recipes";

    public const string ConfirmRequiredMessage =
        "To delete all your recipes, send the header X-Confirm-Delete-All: delete-all-my-recipes.";

    public static IEndpointRouteBuilder MapAccountEndpoints(this IEndpointRouteBuilder app)
    {
        // Sign-in is required by the fallback policy (AuthorizationSetup). One call can issue a
        // delete per recipe the user has, as many store writes as an import or more, so it shares
        // the import budget, per address and per user.
        app.MapDelete("/api/me/data", DeleteAllDataAsync).RequireRateLimiting(RateLimitingSetup.ImportPolicy);
        return app;
    }

    /// <summary>
    /// Deletes every recipe and Idempotency-Key record of the signed-in user (<see cref="UserDataService"/>)
    /// and answers <c>{ "deletedCount": n }</c>, n the recipes this call deleted: a repeat answers 0.
    /// </summary>
    private static async Task<IResult> DeleteAllDataAsync(
        HttpContext context,
        UserDataService userData,
        ILoggerFactory loggers,
        CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var confirm = context.Request.Headers[ConfirmHeader];
        if (confirm.Count != 1 || !string.Equals(confirm[0], ConfirmValue, StringComparison.Ordinal))
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, ConfirmRequiredMessage);
        }

        var deleted = await userData.DeleteAllAsync(user.UserId, cancellationToken);

        // Counts and the server's own trace id only: no user id or other user data.
        loggers.CreateLogger(typeof(AccountEndpoints)).LogInformation(
            "Deleted all data of the signed-in user: {RecipeCount} recipes and {KeyRecordCount} Idempotency-Key records (trace {TraceId})",
            deleted.Recipes,
            deleted.KeyRecords,
            LogSafe.Text(context.TraceIdentifier));
        return Results.Json(new { deletedCount = deleted.Recipes });
    }
}
