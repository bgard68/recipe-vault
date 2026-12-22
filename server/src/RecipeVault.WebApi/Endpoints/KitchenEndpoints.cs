using System.Text.Json;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Kitchen;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// /api/meal-plan and /api/shopping-list: one document each per signed-in user, read and replaced
/// whole. Both run the same handlers. Every route requires a user.
/// </summary>
internal static class KitchenEndpoints
{
    /// <summary>Largest body accepted for either document.</summary>
    public const int MaxBodyBytes = 256 * 1024;

    /// <summary>
    /// The entity tag of a document that does not exist. No store issues it: a Cosmos DB ETag and
    /// the local file's are both longer.
    /// </summary>
    public const string NoDocumentETag = "\"none\"";

    public const string IfMatchRequiredMessage =
        "If-Match is required. Send the ETag you last read, or \"none\" (with the quotes) for a first save.";

    /// <summary>For <c>*</c> too: it would overwrite whatever another tab or device saved.</summary>
    public const string IfMatchOneTagMessage = "If-Match must be one quoted entity tag.";

    public const string ExpectedMealPlanMessage = "Expected { \"entries\": [...] }.";

    public const string ExpectedShoppingListMessage = "Expected { \"items\": [...] }.";

    public static IEndpointRouteBuilder MapKitchenEndpoints(this IEndpointRouteBuilder app)
    {
        MapDocument<IReadOnlyList<MealPlanEntryInput>, MealPlan>(
            app, "/api/meal-plan", KitchenInputMapper.MealPlan, ExpectedMealPlanMessage);
        MapDocument<IReadOnlyList<ShoppingItemInput>, ShoppingList>(
            app, "/api/shopping-list", KitchenInputMapper.ShoppingList, ExpectedShoppingListMessage);
        return app;
    }

    /// <summary>
    /// GET and PUT of one kind of document. A save holds its body in memory as a recipe update
    /// does, so it shares that cap on how many one user runs at once.
    /// </summary>
    private static void MapDocument<TInput, TDocument>(
        IEndpointRouteBuilder app,
        string path,
        Func<JsonElement, TInput?> read,
        string expectedMessage)
        where TInput : class
        where TDocument : class
    {
        app.MapGet(path, (HttpContext context, UserDocumentService<TInput, TDocument> documents, CancellationToken cancellationToken) =>
            GetAsync(context, documents, cancellationToken));
        app.MapPut(path, (HttpContext context, UserDocumentService<TInput, TDocument> documents, CancellationToken cancellationToken) =>
                PutAsync(context, documents, read, expectedMessage, cancellationToken))
            .RequireJsonBody()
            .RequireRateLimiting(RateLimitingSetup.UpdatePolicy);
    }

    private static async Task<IResult> GetAsync<TInput, TDocument>(
        HttpContext context,
        UserDocumentService<TInput, TDocument> documents,
        CancellationToken cancellationToken)
        where TDocument : class
    {
        var user = ClientUser.SignedIn(context.User);
        var (document, version) = await documents.GetAsync(user.UserId, cancellationToken);
        SetETag(context, version);
        return Results.Json(document);
    }

    /// <summary>
    /// Replaces the document. <c>If-Match</c> must name the version it replaces, so one device can
    /// never overwrite another's change unseen.
    /// </summary>
    private static async Task<IResult> PutAsync<TInput, TDocument>(
        HttpContext context,
        UserDocumentService<TInput, TDocument> documents,
        Func<JsonElement, TInput?> read,
        string expectedMessage,
        CancellationToken cancellationToken)
        where TInput : class
        where TDocument : class
    {
        var user = ClientUser.SignedIn(context.User);
        var ifMatch = EntityTag.ParseIfMatch(context.Request.Headers.IfMatch);
        if (ifMatch.Kind == IfMatchKind.Absent)
        {
            return ApiResults.Error(StatusCodes.Status428PreconditionRequired, IfMatchRequiredMessage);
        }

        if (ifMatch.Kind != IfMatchKind.Tag)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, IfMatchOneTagMessage);
        }

        var body = await JsonBodyReader.ReadAsync(context.Request, MaxBodyBytes, cancellationToken);
        if (!body.IsOk)
        {
            return body.Error;
        }

        if (read(body.Body) is not { } input)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, expectedMessage);
        }

        var expectedVersion = ifMatch.Tag == NoDocumentETag ? null : ifMatch.Tag;
        var result = await documents.SaveAsync(user.UserId, input, expectedVersion, cancellationToken);
        switch (result.Status)
        {
            case UserDocumentSaveStatus.Saved:
                SetETag(context, result.Version);
                return Results.Json(result.Document);
            case UserDocumentSaveStatus.Changed:
                SetETag(context, result.Version);
                return ApiResults.Error(StatusCodes.Status412PreconditionFailed, result.Error!);
            default:
                return ApiResults.Error(StatusCodes.Status400BadRequest, result.Error!);
        }
    }

    private static void SetETag(HttpContext context, string? version) =>
        context.Response.Headers.ETag = version is null ? NoDocumentETag : EntityTag.FromVersion(version);
}
