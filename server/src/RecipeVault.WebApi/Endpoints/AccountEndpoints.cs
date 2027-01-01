using RecipeVault.Application.Account;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>/api/me/...: the signed-in user's own account data. Every route requires a user.</summary>
internal static class AccountEndpoints
{
    /// <summary>The header a delete-all must carry, so no stray or replayed DELETE can wipe an account.</summary>
    public const string ConfirmHeader = "X-Confirm-Delete-All";

    /// <summary>The one value <see cref="ConfirmHeader"/> accepts without <c>parts</c> (exact, case-sensitive).</summary>
    public const string ConfirmValue = "delete-all-my-recipes";

    public const string ConfirmRequiredMessage =
        "To delete all your recipes, send the header X-Confirm-Delete-All: delete-all-my-recipes.";

    /// <summary>
    /// The one value it accepts with <c>parts</c>. Different on purpose: an older version of this API
    /// ignores <c>parts</c> and would delete the recipes of someone who chose only the shopping list,
    /// but it refuses this value, so after a rollback nothing is lost.
    /// </summary>
    public const string ConfirmChosenValue = "delete-chosen-data";

    public const string ConfirmChosenRequiredMessage =
        "To delete the chosen data, send the header X-Confirm-Delete-All: delete-chosen-data.";

    /// <summary>Whether the request has <see cref="ConfirmHeader"/> once, with exactly this value.</summary>
    public static bool IsConfirmed(HttpRequest request, string value)
    {
        var confirm = request.Headers[ConfirmHeader];
        return confirm.Count == 1 && string.Equals(confirm[0], value, StringComparison.Ordinal);
    }

    public static IEndpointRouteBuilder MapAccountEndpoints(this IEndpointRouteBuilder app)
    {
        // Sign-in is required by the fallback policy (AuthorizationSetup). One call can issue a
        // delete per recipe the user has, as many store writes as an import or more, so it shares
        // the import budget, per address and per user.
        app.MapDelete("/api/me/data", DeleteAllDataAsync).WithMetadata(new NeverRefused()).RequireRateLimiting(RateLimitingSetup.ImportPolicy);
        return app;
    }

    /// <summary>
    /// Deletes the parts of the signed-in user's data that <c>?parts=</c> names
    /// (<see cref="UserDataPartsQuery"/>, <see cref="UserDataService"/>), the pictures with the recipes, and answers
    /// <c>{ "deletedCount": n, "deletedParts": [...] }</c>, n the recipes this call deleted: a repeat
    /// answers 0. Without <c>parts</c> it deletes the recipes only and answers <c>deletedCount</c>
    /// alone, as before there was a choice: a tab still open from then promised its user just that.
    /// The deleted recipes that are still kept go with the recipes, and are not counted.
    /// </summary>
    private static async Task<IResult> DeleteAllDataAsync(
        HttpContext context,
        DeletedRecipeService recipes,
        ILoggerFactory loggers,
        CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var choice = context.Request.Query["parts"];
        var chosen = choice.Count > 0;
        if (!IsConfirmed(context.Request, chosen ? ConfirmChosenValue : ConfirmValue))
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, chosen ? ConfirmChosenRequiredMessage : ConfirmRequiredMessage);
        }

        if ((chosen ? UserDataPartsQuery.Parse(choice) : UserDataParts.Recipes) is not { } parts)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, UserDataPartsQuery.InvalidMessage);
        }

        var deleted = await recipes.DeleteUserDataAsync(user.UserId, parts, cancellationToken);

        // The parts' own names, counts and the server's own trace id only: no user id or other user data.
        loggers.CreateLogger(typeof(AccountEndpoints)).LogInformation(
            "Deleted all data of the signed-in user in these parts: {Parts} ({RecipeCount} recipes and {KeyRecordCount} Idempotency-Key records, trace {TraceId})",
            parts,
            deleted.Recipes,
            deleted.KeyRecords,
            LogSafe.Text(context.TraceIdentifier));
        return chosen
            ? Results.Json(new { deletedCount = deleted.Recipes, deletedParts = UserDataPartsQuery.Names(parts) })
            : Results.Json(new { deletedCount = deleted.Recipes });
    }
}
