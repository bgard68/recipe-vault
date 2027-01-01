using System.Text.Json;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>/api/recipes: the signed-in user's recipes. Every route requires a user.</summary>
internal static class RecipeEndpoints
{
    /// <summary>Largest body accepted for a new recipe. Real recipes are a few KB.</summary>
    public const int MaxRecipeBodyBytes = 64 * 1024;

    /// <summary>Largest body accepted for an import (up to 100 recipes).</summary>
    public const int MaxImportBodyBytes = 1024 * 1024;

    /// <summary>
    /// Largest body accepted for an update: the import's limit, because an import can save one
    /// recipe far larger than <see cref="MaxRecipeBodyBytes"/> and the web form sends every field
    /// back on each save, so a smaller limit would leave that recipe impossible to edit.
    /// </summary>
    public const int MaxUpdateBodyBytes = MaxImportBodyBytes;

    /// <summary>Largest body accepted for a samples restore: it only carries the mode.</summary>
    public const int MaxRestoreBodyBytes = 1024;

    /// <summary>The one value of <c>?undo=</c> that asks for a delete that can be undone.</summary>
    private const string UndoValue = "true";

    public const string SignInToViewMessage = "Please sign in to view your recipes.";
    public const string ExpectedArrayMessage = "Expected an array of recipes.";
    public const string RestoreModeMessage = "Expected { \"mode\": \"missing\" } or { \"mode\": \"reset\" }.";

    public static IEndpointRouteBuilder MapRecipeEndpoints(this IEndpointRouteBuilder app)
    {
        // Sign-in is required by the fallback policy (AuthorizationSetup), which answers anonymous
        // callers with a 401 before a handler runs; the list has its own 401 message.
        var recipes = app.MapGroup("/api/recipes");
        recipes.MapGet("/", RecipeListEndpoint.ListAsync)
            .WithMetadata(new UnauthenticatedMessage(SignInToViewMessage), new DailyByteLimit(DailyByteKind.Lists))
            .RequireRateLimiting(RateLimitingSetup.ListPolicy);
        recipes.MapGet("/{id}", GetAsync);
        recipes.MapPost("/", CreateAsync).RequireJsonBody();
        recipes.MapPut("/{id}", UpdateAsync).RequireJsonBody().RequireRateLimiting(RateLimitingSetup.UpdatePolicy);
        recipes.MapDelete("/{id}", DeleteAsync).WithMetadata(new NeverRefused());
        recipes.MapPost("/import", ImportAsync).RequireJsonBody().RequireRateLimiting(RateLimitingSetup.ImportPolicy);

        // A restore writes a batch of recipes like an import does, so it shares the import budget.
        recipes.MapPost("/samples/restore", RestoreSamplesAsync).RequireJsonBody().RequireRateLimiting(RateLimitingSetup.ImportPolicy);
        return app;
    }

    /// <summary>
    /// The <c>etags</c> object of a list, import or restore response: recipe id to the exact
    /// <c>ETag</c> header value a GET of that recipe would carry, so the client can send it as
    /// <c>If-Match</c> without reading each recipe again. Added beside <c>recipes</c>; the Recipe
    /// JSON itself is unchanged.
    /// </summary>
    internal static Dictionary<string, string> ETags(IReadOnlyDictionary<string, string> versions) =>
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
        return ToResult(context, KeyedWriteResponse.Report(context, outcome), StatusCodes.Status201Created);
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

        var body = await JsonBodyReader.ReadAsync(context.Request, MaxUpdateBodyBytes, cancellationToken);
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

    /// <summary>
    /// As <see cref="UpdateAsync"/>: <c>If-Match: "tag"</c> makes it one conditional delete. Its sharing and its
    /// public copy go too; the recipe and its picture are kept for a while (<see cref="DeletedRecipeEndpoints"/>).
    /// <c>?undo=true</c> deletes only if it is kept (409 otherwise), and the answer then has its
    /// <c>deletedId</c>. Without it the answer is what it was before recipes were kept.
    /// </summary>
    private static async Task<IResult> DeleteAsync(string id, HttpContext context, DeletedRecipeService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var ifMatch = EntityTag.ParseIfMatch(context.Request.Headers.IfMatch);
        if (ifMatch.Kind == IfMatchKind.Malformed)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, EntityTag.MalformedIfMatchMessage);
        }

        // Exactly one "true"; anything else is as if it were left out.
        var undo = context.Request.Query["undo"] is [UndoValue];
        var version = ifMatch.Kind == IfMatchKind.Tag ? ifMatch.Tag : null;
        var result = await recipes.DeleteAsync(user.UserId, id, version, mustBeKept: undo, cancellationToken);
        return result.Status switch
        {
            RecipeResultStatus.Ok when undo => Results.Json(new { deleted = true, id, deletedId = result.Value!.DeletedId }),
            RecipeResultStatus.Ok => Results.Json(new { deleted = true, id }),
            RecipeResultStatus.PreconditionFailed => PreconditionFailed(context, result.Version!, result.Error!),
            RecipeResultStatus.Conflict => ApiResults.Error(StatusCodes.Status409Conflict, result.Error!),
            RecipeResultStatus.LimitReached => ApiResults.Error(StatusCodes.Status422UnprocessableEntity, result.Error!),
            _ => ApiResults.RecipeNotFound(),
        };
    }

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
            result = KeyedWriteResponse.Report(context, outcome);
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
    /// request (the IETF draft's code) or for a per-user limit (recipes, or their size), and 409 while the key's
    /// first request is still running; anything else is the caller's input, 400.
    /// </summary>
    private static int RefusalStatus(RecipeResultStatus status) => status switch
    {
        RecipeResultStatus.KeyReused or RecipeResultStatus.LimitReached => StatusCodes.Status422UnprocessableEntity,
        RecipeResultStatus.Conflict => StatusCodes.Status409Conflict,
        _ => StatusCodes.Status400BadRequest,
    };

    /// <summary>A reset also removes the sharing and the pictures of the sample versions it overwrites.</summary>
    private static async Task<IResult> RestoreSamplesAsync(HttpContext context, PublishedRecipeRemovalService recipes, CancellationToken cancellationToken)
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

    /// <summary>The answer to a change of one recipe, whose picture is changed the same way (<see cref="PhotoEndpoints"/>).</summary>
    internal static IResult ToResult(HttpContext context, RecipeResult<Recipe> result, int successStatus)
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
