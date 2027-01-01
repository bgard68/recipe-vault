using Microsoft.Extensions.Options;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// /api/deleted-recipes: the signed-in user's deleted recipes that are still kept. Every route requires a
/// user, and works with <see cref="DeletedRecipesOptions"/> off too: what is kept can always be restored or
/// erased. Somebody else's id, a malformed one and one that is gone all get the same answer.
/// </summary>
internal static class DeletedRecipeEndpoints
{
    /// <summary>Largest body accepted for a restore: it carries nothing, but must be JSON (<see cref="JsonContentType"/>).</summary>
    public const int MaxRestoreBodyBytes = 1024;

    private const string Route = "/api/deleted-recipes";

    public static IServiceCollection AddRecipeVaultDeletedRecipes(this IServiceCollection services)
    {
        services.AddOptions<DeletedRecipesOptions>().BindConfiguration(DeletedRecipesOptions.SectionName);

        // Everything but the switch comes from the container, so this names no store port.
        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptionsMonitor<DeletedRecipesOptions>>();
            Func<bool> isOn = () => options.CurrentValue.IsOn;
            return ActivatorUtilities.CreateInstance<DeletedRecipeService>(sp, isOn);
        });
        return services;
    }

    public static IEndpointRouteBuilder MapDeletedRecipeEndpoints(this IEndpointRouteBuilder app)
    {
        var logger = app.ServiceProvider.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(DeletedRecipeEndpoints));
        var settings = app.ServiceProvider.GetRequiredService<IOptions<DeletedRecipesOptions>>().Value;
        if (settings.IsInvalid)
        {
            logger.LogWarning("DeletedRecipes:Enabled is neither true nor false, so deleted recipes are not kept.");
        }

        // Always, with the setting's name: one that was mistyped has no other effect than that this says "on".
        logger.LogInformation("Recently deleted (DeletedRecipes:Enabled) is {State}.", settings.IsOn ? "on" : "off");

        // Sign-in is required by the fallback policy (AuthorizationSetup).
        app.MapGet(Route, ListAsync);

        // It can write a picture, so it shares the budget for saving those.
        app.MapPost(Route + "/{id}/restore", RestoreAsync).RequireJsonBody().RequireRateLimiting(RateLimitingSetup.PhotoPolicy);
        app.MapDelete(Route + "/{id}", DeleteForeverAsync).WithMetadata(new NeverRefused());

        // Several store writes per recipe kept, so it shares the import budget, as DELETE /api/me/data does.
        app.MapDelete(Route, EmptyAsync).WithMetadata(new NeverRefused()).RequireRateLimiting(RateLimitingSetup.ImportPolicy);
        return app;
    }

    private static async Task<IResult> ListAsync(HttpContext context, DeletedRecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var kept = await recipes.ListAsync(user.UserId, cancellationToken);
        return Results.Json(new { recipes = kept.Recipes.Select(DeletedRecipeAnswer.From).ToList(), full = kept.Full });
    }

    /// <summary>The same restore again gets the same answer, so a lost one can be sent again.</summary>
    private static async Task<IResult> RestoreAsync(
        string id, HttpContext context, DeletedRecipeService recipes, ILoggerFactory loggers, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var body = await JsonBodyReader.ReadAsync(context.Request, MaxRestoreBodyBytes, cancellationToken);
        if (!body.IsOk)
        {
            return body.Error;
        }

        var result = await recipes.RestoreAsync(user.UserId, id, cancellationToken);
        switch (result.Status)
        {
            case RestoreResultStatus.Ok:
                // Here and below a count and the server's own trace id only: no user id, recipe id or title.
                loggers.CreateLogger(typeof(DeletedRecipeEndpoints)).LogInformation(
                    "Restored {Count} deleted recipe (trace {TraceId})", 1, LogSafe.Text(context.TraceIdentifier));
                context.Response.Headers.ETag = EntityTag.FromVersion(result.Version!);
                return Results.Json(new { recipe = result.Recipe, newId = result.NewId });
            case RestoreResultStatus.LimitReached:
                return ApiResults.LimitReached(result.Error!, CodeOf(result.Limit!.Value));
            default:
                return ApiResults.RecipeNotFound();
        }
    }

    /// <summary>204 once it is not kept any more, also when it was not before.</summary>
    private static async Task<IResult> DeleteForeverAsync(
        string id, HttpContext context, DeletedRecipeService recipes, ILoggerFactory loggers, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        await recipes.DeleteForeverAsync(user.UserId, id, cancellationToken);
        loggers.CreateLogger(typeof(DeletedRecipeEndpoints)).LogInformation(
            "Deleted at most {Count} kept recipe for good (trace {TraceId})", 1, LogSafe.Text(context.TraceIdentifier));
        return Results.NoContent();
    }

    /// <summary>
    /// 204 once nothing is kept, also when nothing was. Only with the confirmation that deleting the chosen
    /// parts of an account needs: a <see cref="DeleteForeverAsync"/> whose id is empty or a dot arrives here.
    /// </summary>
    private static async Task<IResult> EmptyAsync(
        HttpContext context, DeletedRecipeService recipes, ILoggerFactory loggers, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        if (!AccountEndpoints.IsConfirmed(context.Request, AccountEndpoints.ConfirmChosenValue))
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, AccountEndpoints.ConfirmChosenRequiredMessage);
        }

        await recipes.EmptyAsync(user.UserId, cancellationToken);

        // No count: the store does not say how many there were, and a read only for this line could fail
        // and keep the user from erasing.
        loggers.CreateLogger(typeof(DeletedRecipeEndpoints)).LogInformation(
            "Deleted all kept recipes of the signed-in user for good (trace {TraceId})", LogSafe.Text(context.TraceIdentifier));
        return Results.NoContent();
    }

    private static string CodeOf(RestoreLimit limit) => limit switch
    {
        RestoreLimit.Recipes => "recipes",
        RestoreLimit.Storage => "storage",
        RestoreLimit.Photos => "photos",
        _ => throw new ArgumentOutOfRangeException(nameof(limit), limit, "Unknown restore limit."),
    };

    private sealed record DeletedRecipeAnswer(string DeletedId, string RecipeId, string Title, string DeletedAt, int DaysLeft)
    {
        public static DeletedRecipeAnswer From(KeptRecipe kept) =>
            new(kept.Recipe.Id, kept.Recipe.RecipeId, kept.Recipe.Title, kept.Recipe.DeletedAt, kept.DaysLeft);
    }
}
