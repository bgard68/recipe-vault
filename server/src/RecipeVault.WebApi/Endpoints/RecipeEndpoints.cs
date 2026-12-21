using System.Text.Json;
using RecipeVault.Application.Idempotency;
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
        return Results.Json(new
        {
            storage = recipes.StorageBackend,
            user,
            recipes = list.Recipes(),
            etags = ETags(list.VersionsById()),
        });
    }

    /// <summary>
    /// The <c>etags</c> object of a list, import or restore response: recipe id to the exact
    /// <c>ETag</c> header value a GET of that recipe would carry, so the client can send it as
    /// <c>If-Match</c> without reading each recipe again. Added beside <c>recipes</c>; the Recipe
    /// JSON itself is unchanged.
    /// </summary>
    private static Dictionary<string, string> ETags(IReadOnlyDictionary<string, string> versions) =>
        versions.ToDictionary(v => v.Key, v => EntityTag.FromVersion(v.Value), StringComparer.Ordinal);

    private static async Task<IResult> GetAsync(string id, HttpContext context, RecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var found = await recipes.GetVersionedAsync(user.UserId, id, cancellationToken);
        if (found is null)
        {
            return ApiResults.RecipeNotFound();
        }

        SetETag(context, found.Version);
        return Results.Json(found.Recipe);
    }

    /// <summary>
    /// With a valid <c>Idempotency-Key</c>, a repeat of the same request saves nothing more and
    /// answers with the first result (<see cref="IdempotentRecipeService"/>); without one, as before.
    /// </summary>
    private static async Task<IResult> CreateAsync(
        HttpContext context,
        RecipeService recipes,
        IdempotentRecipeService keyed,
        CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var (keyKind, key) = IdempotencyKeyHeader.Parse(context.Request);
        if (keyKind == IdempotencyKeyKind.Invalid)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, IdempotencyKeyHeader.InvalidMessage);
        }

        var body = await JsonBodyReader.ReadAsync(context.Request, MaxRecipeBodyBytes, cancellationToken);
        if (!body.IsOk)
        {
            return body.Error;
        }

        var input = RecipeInputMapper.FromBody(body.Body);
        if (keyKind == IdempotencyKeyKind.Absent)
        {
            var result = await recipes.CreateAsync(user.UserId, input, cancellationToken);
            return ToResult(context, result, StatusCodes.Status201Created);
        }

        var outcome = await keyed.CreateAsync(user.UserId, key!, input, cancellationToken);
        MarkReplayed(context, outcome.Replayed);
        return ToResult(context, outcome.Result, StatusCodes.Status201Created);
    }

    /// <summary>
    /// With <c>If-Match: "tag"</c>, one conditional replace (412 with the current ETag when the
    /// recipe changed); without it, or with <c>If-Match: *</c> ("it exists", and a missing recipe
    /// is 404 either way), the unconditional update existing clients rely on.
    /// </summary>
    private static async Task<IResult> UpdateAsync(string id, HttpContext context, RecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var ifMatch = EntityTag.ParseIfMatch(context.Request.Headers.IfMatch);
        if (ifMatch.Kind == IfMatchKind.Malformed)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, EntityTag.MalformedIfMatchMessage);
        }

        var body = await JsonBodyReader.ReadAsync(context.Request, MaxRecipeBodyBytes, cancellationToken);
        if (!body.IsOk)
        {
            return body.Error;
        }

        var input = RecipeInputMapper.FromBody(body.Body);
        var result = ifMatch.Kind == IfMatchKind.Tag
            ? await recipes.UpdateIfMatchAsync(user.UserId, id, input, ifMatch.Tag!, cancellationToken)
            : await recipes.UpdateAsync(user.UserId, id, input, cancellationToken);
        return ToResult(context, result, StatusCodes.Status200OK);
    }

    /// <summary>As <see cref="UpdateAsync"/>: <c>If-Match: "tag"</c> makes it one conditional delete.</summary>
    private static async Task<IResult> DeleteAsync(string id, HttpContext context, RecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var ifMatch = EntityTag.ParseIfMatch(context.Request.Headers.IfMatch);
        if (ifMatch.Kind == IfMatchKind.Malformed)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, EntityTag.MalformedIfMatchMessage);
        }

        if (ifMatch.Kind != IfMatchKind.Tag)
        {
            var deleted = await recipes.DeleteAsync(user.UserId, id, cancellationToken);
            return deleted ? Deleted(id) : ApiResults.RecipeNotFound();
        }

        var result = await recipes.DeleteIfMatchAsync(user.UserId, id, ifMatch.Tag!, cancellationToken);
        return result.Status switch
        {
            RecipeResultStatus.Ok => Deleted(id),
            RecipeResultStatus.PreconditionFailed => PreconditionFailed(context, result.Version!, result.Error!),
            _ => ApiResults.RecipeNotFound(),
        };
    }

    private static IResult Deleted(string id) => Results.Json(new { deleted = true, id });

    /// <summary>As <see cref="CreateAsync"/>: a valid <c>Idempotency-Key</c> makes a repeat replay the first import.</summary>
    private static async Task<IResult> ImportAsync(
        HttpContext context,
        RecipeService recipes,
        IdempotentRecipeService keyed,
        CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var (keyKind, key) = IdempotencyKeyHeader.Parse(context.Request);
        if (keyKind == IdempotencyKeyKind.Invalid)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, IdempotencyKeyHeader.InvalidMessage);
        }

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
        RecipeResult<IReadOnlyList<Recipe>> result;
        if (keyKind == IdempotencyKeyKind.Absent)
        {
            result = await recipes.ImportAsync(user.UserId, inputs, cancellationToken);
        }
        else
        {
            var outcome = await keyed.ImportAsync(user.UserId, key!, inputs, cancellationToken);
            MarkReplayed(context, outcome.Replayed);
            result = outcome.Result;
        }

        if (result.Status != RecipeResultStatus.Ok)
        {
            return ApiResults.Error(RefusalStatus(result.Status), result.Error!);
        }

        var imported = result.Value!;
        return Results.Json(
            new { importedCount = imported.Count, recipes = imported, etags = ETags(result.Versions!) },
            statusCode: StatusCodes.Status201Created);
    }

    /// <summary>
    /// The status for a refused import or samples restore: 422 for an Idempotency-Key reused with another
    /// request (the IETF draft's code) or for the per-user recipe cap, and 409 while the key's
    /// first request is still running; anything else is the caller's input, 400.
    /// </summary>
    private static int RefusalStatus(RecipeResultStatus status) => status switch
    {
        RecipeResultStatus.KeyReused or RecipeResultStatus.LimitReached => StatusCodes.Status422UnprocessableEntity,
        RecipeResultStatus.Conflict => StatusCodes.Status409Conflict,
        _ => StatusCodes.Status400BadRequest,
    };

    /// <summary>Marks a response that replays an earlier request's result, as many idempotency-key APIs do.</summary>
    private static void MarkReplayed(HttpContext context, bool replayed)
    {
        if (replayed)
        {
            context.Response.Headers[IdempotencyKeyHeader.ReplayedHeader] = "true";
        }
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

        var result = await recipes.RestoreSamplesAsync(user.UserId, mode, cancellationToken);
        if (result.Status != RecipeResultStatus.Ok)
        {
            return ApiResults.Error(RefusalStatus(result.Status), result.Error!);
        }

        var restored = result.Value!;
        return Results.Json(new { restoredCount = restored.Count, recipes = restored, etags = ETags(result.Versions!) });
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

    private static IResult ToResult(HttpContext context, RecipeResult<Recipe> result, int successStatus)
    {
        switch (result.Status)
        {
            case RecipeResultStatus.Ok:
                SetETag(context, result.Version!);
                return Results.Json(result.Value, statusCode: successStatus);
            case RecipeResultStatus.NotFound:
                return ApiResults.RecipeNotFound();
            case RecipeResultStatus.Conflict:
                return ApiResults.Error(StatusCodes.Status409Conflict, result.Error!);
            case RecipeResultStatus.PreconditionFailed:
                return PreconditionFailed(context, result.Version!, result.Error!);
            case RecipeResultStatus.KeyReused:
            case RecipeResultStatus.LimitReached:
                return ApiResults.Error(StatusCodes.Status422UnprocessableEntity, result.Error!);
            default:
                return ApiResults.Error(StatusCodes.Status400BadRequest, result.Error!);
        }
    }

    /// <summary>412 with the recipe's current ETag, so the client can reload or merge and retry.</summary>
    private static IResult PreconditionFailed(HttpContext context, string currentVersion, string message)
    {
        SetETag(context, currentVersion);
        return ApiResults.Error(StatusCodes.Status412PreconditionFailed, message);
    }

    private static void SetETag(HttpContext context, string version) =>
        context.Response.Headers.ETag = EntityTag.FromVersion(version);
}
