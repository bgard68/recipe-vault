using System.Text.Json;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>/api/recipes: the signed-in user's recipes. Every route requires a user.</summary>
internal static class RecipeEndpoints
{
    /// <summary>Largest body accepted for one recipe (create/update). Real recipes are a few KB.</summary>
    public const int MaxRecipeBodyBytes = 64 * 1024;

    /// <summary>Largest body accepted for an import (up to 100 recipes).</summary>
    public const int MaxImportBodyBytes = 1024 * 1024;

    /// <summary>Largest body accepted for a samples restore: it only carries the mode.</summary>
    public const int MaxRestoreBodyBytes = 1024;

    public const string SignInToViewMessage = "Please sign in to view your recipes.";
    public const string ExpectedArrayMessage = "Expected an array of recipes.";
    public const string RestoreModeMessage = "Expected { \"mode\": \"missing\" } or { \"mode\": \"reset\" }.";

    public static IEndpointRouteBuilder MapRecipeEndpoints(this IEndpointRouteBuilder app)
    {
        // Sign-in is required by the fallback policy (AuthorizationSetup), which answers anonymous
        // callers with a 401 before a handler runs; the list has its own 401 message.
        var recipes = app.MapGroup("/api/recipes");
        recipes.MapGet("/", ListAsync).WithMetadata(new UnauthenticatedMessage(SignInToViewMessage));
        recipes.MapGet("/{id}", GetAsync);
        recipes.MapPost("/", CreateAsync);
        recipes.MapPut("/{id}", UpdateAsync);
        recipes.MapDelete("/{id}", DeleteAsync);
        recipes.MapPost("/import", ImportAsync).RequireRateLimiting(RateLimitingSetup.ImportPolicy);

        // A restore writes a batch of recipes like an import does, so it shares the import budget.
        recipes.MapPost("/samples/restore", RestoreSamplesAsync).RequireRateLimiting(RateLimitingSetup.ImportPolicy);
        return app;
    }

    private static async Task<IResult> ListAsync(HttpContext context, RecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var query = context.Request.Query;
        var filter = new RecipeQuery(
            Search: query["q"].FirstOrDefault(),
            Category: query["category"].FirstOrDefault(),
            FavoritesOnly: query["favorite"].FirstOrDefault() == "true");
        var list = await recipes.ListAsync(user.UserId, filter, cancellationToken);
        return Results.Json(new { storage = recipes.StorageBackend, user, recipes = list });
    }

    private static async Task<IResult> GetAsync(string id, HttpContext context, RecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var recipe = await recipes.GetAsync(user.UserId, id, cancellationToken);
        return recipe is null ? ApiResults.RecipeNotFound() : Results.Json(recipe);
    }

    private static async Task<IResult> CreateAsync(HttpContext context, RecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var body = await JsonBodyReader.ReadAsync(context.Request, MaxRecipeBodyBytes, cancellationToken);
        if (!body.IsOk)
        {
            return body.Error;
        }

        var result = await recipes.CreateAsync(user.UserId, RecipeInputMapper.FromBody(body.Body), cancellationToken);
        return ToResult(result, StatusCodes.Status201Created);
    }

    private static async Task<IResult> UpdateAsync(string id, HttpContext context, RecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var body = await JsonBodyReader.ReadAsync(context.Request, MaxRecipeBodyBytes, cancellationToken);
        if (!body.IsOk)
        {
            return body.Error;
        }

        var result = await recipes.UpdateAsync(user.UserId, id, RecipeInputMapper.FromBody(body.Body), cancellationToken);
        return ToResult(result, StatusCodes.Status200OK);
    }

    private static async Task<IResult> DeleteAsync(string id, HttpContext context, RecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var deleted = await recipes.DeleteAsync(user.UserId, id, cancellationToken);
        return deleted ? Results.Json(new { deleted = true, id }) : ApiResults.RecipeNotFound();
    }

    private static async Task<IResult> ImportAsync(HttpContext context, RecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var body = await JsonBodyReader.ReadAsync(context.Request, MaxImportBodyBytes, cancellationToken);
        if (!body.IsOk)
        {
            return body.Error;
        }

        // Either a bare array or { "recipes": [...] }.
        var list = body.Body.ValueKind switch
        {
            JsonValueKind.Array => body.Body,
            JsonValueKind.Object when body.Body.TryGetProperty("recipes", out var inner) && inner.ValueKind == JsonValueKind.Array => inner,
            _ => (JsonElement?)null,
        };
        if (list is not { } entries)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, ExpectedArrayMessage);
        }

        var inputs = entries.EnumerateArray().Select(RecipeInputMapper.FromImportEntry).ToList();
        var result = await recipes.ImportAsync(user.UserId, inputs, cancellationToken);
        if (result.Status != RecipeResultStatus.Ok)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, result.Error!);
        }

        var imported = result.Value!;
        return Results.Json(new { importedCount = imported.Count, recipes = imported }, statusCode: StatusCodes.Status201Created);
    }

    private static async Task<IResult> RestoreSamplesAsync(HttpContext context, RecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var body = await JsonBodyReader.ReadAsync(context.Request, MaxRestoreBodyBytes, cancellationToken);
        if (!body.IsOk)
        {
            return body.Error;
        }

        if (ParseRestoreMode(body.Body) is not { } mode)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, RestoreModeMessage);
        }

        var restored = await recipes.RestoreSamplesAsync(user.UserId, mode, cancellationToken);
        return Results.Json(new { restoredCount = restored.Count, recipes = restored });
    }

    /// <summary>The mode from <c>{ "mode": "missing" | "reset" }</c>; null for anything else, including no mode.</summary>
    private static SampleRestoreMode? ParseRestoreMode(JsonElement body)
    {
        if (body.ValueKind != JsonValueKind.Object
            || !body.TryGetProperty("mode", out var mode)
            || mode.ValueKind != JsonValueKind.String)
        {
            return null;
        }

        return mode.GetString() switch
        {
            "missing" => SampleRestoreMode.Missing,
            "reset" => SampleRestoreMode.Reset,
            _ => null,
        };
    }

    private static IResult ToResult(RecipeResult<Recipe> result, int successStatus) => result.Status switch
    {
        RecipeResultStatus.Ok => Results.Json(result.Value, statusCode: successStatus),
        RecipeResultStatus.NotFound => ApiResults.RecipeNotFound(),
        RecipeResultStatus.Conflict => ApiResults.Error(StatusCodes.Status409Conflict, result.Error!),
        _ => ApiResults.Error(StatusCodes.Status400BadRequest, result.Error!),
    };
}
