using Microsoft.Net.Http.Headers;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Domain.Photos;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// /api/recipes/{id}/photo: the user's own picture of a recipe, as raw JPEG bytes and not as JSON.
/// Every route requires a user. Saving and removing need neither <c>If-Match</c> nor an
/// <c>Idempotency-Key</c>: doing either twice is the same as doing it once.
/// </summary>
internal static class PhotoEndpoints
{
    public const string UnsupportedMessage = "Content-Type must be image/jpeg.";
    public const string NoPhotoMessage = "This recipe has no photo.";

    private const string JpegType = "image/jpeg";
    private const string Route = "/api/recipes/{id}/photo";

    /// <summary>
    /// How long to wait after a 503. The web app sends pictures one after another, so each is told
    /// when to try again; Cosmos DB gives no time of its own when it is unavailable.
    /// </summary>
    private const int RetryAfterSeconds = 5;

    public static IServiceCollection AddRecipeVaultPhotos(this IServiceCollection services)
    {
        services.AddSingleton<RecipePhotoService>();
        services.AddSingleton<RecipeRemovalService>();
        return services;
    }

    public static IEndpointRouteBuilder MapPhotoEndpoints(this IEndpointRouteBuilder app)
    {
        // Sign-in is required by the fallback policy (AuthorizationSetup).
        var retry = new RetryAfterWhenUnavailable(RetryAfterSeconds);
        app.MapGet(Route, GetAsync).WithMetadata(retry, new DailyByteLimit(DailyByteKind.Photos));
        app.MapPut(Route, SaveAsync).WithMetadata(retry).AddEndpointFilter(RefuseOtherContentAsync).RequireRateLimiting(RateLimitingSetup.PhotoPolicy);
        app.MapDelete(Route, RemoveAsync).WithMetadata(retry);
        return app;
    }

    private static async Task<IResult> GetAsync(string id, HttpContext context, RecipePhotoService photos, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        if (await photos.FindAsync(user.UserId, id, cancellationToken) is not { } photo)
        {
            return ApiResults.Error(StatusCodes.Status404NotFound, NoPhotoMessage);
        }

        context.Response.Headers.ETag = $"\"{photo.Hash}\"";
        return Results.Bytes(photo.Jpeg, JpegType);
    }

    private static async Task<IResult> SaveAsync(string id, HttpContext context, RecipePhotoService photos, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var (photo, refusal) = await BoundedBodyReader.ReadAsync(
            context.Request, JpegPhoto.MaxBytes, Parse, TooLarge, cancellationToken);
        return photo is null
            ? refusal!
            : RecipeEndpoints.ToResult(context, await photos.SaveAsync(user.UserId, id, photo, cancellationToken), StatusCodes.Status200OK);
    }

    /// <summary>A public copy of the picture goes too.</summary>
    private static async Task<IResult> RemoveAsync(string id, HttpContext context, PublishedRecipeRemovalService recipes, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        return RecipeEndpoints.ToResult(context, await recipes.RemovePhotoAsync(user.UserId, id, cancellationToken), StatusCodes.Status200OK);
    }

    private static (JpegPhoto? Photo, IResult? Refusal) Parse(ReadOnlySpan<byte> body) =>
        JpegPhoto.TryParse(body, out var photo, out var error)
            ? (photo, null)
            : (null, ApiResults.Error(StatusCodes.Status400BadRequest, error));

    private static (JpegPhoto? Photo, IResult? Refusal) TooLarge() =>
        (null, ApiResults.Error(StatusCodes.Status413PayloadTooLarge, BoundedBodyReader.TooLargeMessage(JpegPhoto.MaxBytes)));

    /// <summary>
    /// 415 for anything not declared as a JPEG. As for JSON bodies (<see cref="JsonContentType"/>), after
    /// sign-in, and a page on another site cannot send this type without a CORS preflight.
    /// </summary>
    private static ValueTask<object?> RefuseOtherContentAsync(EndpointFilterInvocationContext invocation, EndpointFilterDelegate next) =>
        MediaTypeHeaderValue.TryParse(invocation.HttpContext.Request.ContentType, out var type)
            && type.MediaType.Equals(JpegType, StringComparison.OrdinalIgnoreCase)
                ? next(invocation)
                : ValueTask.FromResult<object?>(ApiResults.Error(StatusCodes.Status415UnsupportedMediaType, UnsupportedMessage));
}
