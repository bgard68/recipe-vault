using Microsoft.Net.Http.Headers;
using RecipeVault.Application.Publishing;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// /api/public: the recipes the site's owner made public and their pictures, for anyone, without a
/// sign-in. Answered from memory (<see cref="PublicRecipeCache"/>), with budgets of their own.
/// </summary>
internal static class PublicRecipeEndpoints
{
    public const string PhotoNotFoundMessage = "Photo not found.";

    public static IEndpointRouteBuilder MapPublicRecipeEndpoints(this IEndpointRouteBuilder app)
    {
        // "no-cache" may be stored but is asked about every time, so a recipe that is taken back goes at once.
        app.MapGet("/api/public/recipes", ListAsync)
            .AllowAnonymous()
            .WithMetadata(new PublicCacheControl("no-cache"), new DailyByteLimit(DailyByteKind.PublicRecipes))
            .RequireRateLimiting(RateLimitingSetup.PublicPolicy);

        // The hash names exactly these bytes, so a stored picture is never the wrong one.
        app.MapGet("/api/public/photos/{hash}", PhotoAsync)
            .AllowAnonymous()
            .WithMetadata(new PublicCacheControl("public, max-age=86400"), new DailyByteLimit(DailyByteKind.PublicPhotos))
            .RequireRateLimiting(RateLimitingSetup.PublicPolicy);
        return app;
    }

    /// <summary>Results.Bytes answers a matching If-None-Match with a 304.</summary>
    private static async Task<IResult> ListAsync(PublicRecipeCache recipes, CancellationToken cancellationToken)
    {
        var snapshot = await recipes.GetAsync(cancellationToken);
        return Results.Bytes(snapshot.Json, "application/json; charset=utf-8", entityTag: Tag(snapshot.Tag));
    }

    /// <summary>One 404 for a hash that is malformed, unknown or not public any more.</summary>
    private static async Task<IResult> PhotoAsync(string hash, PublicPhotoCache photos, CancellationToken cancellationToken) =>
        await photos.FindAsync(hash, cancellationToken) is { } photo
            ? Results.Bytes(photo.Jpeg, "image/jpeg", entityTag: Tag(photo.Hash))
            : ApiResults.Error(StatusCodes.Status404NotFound, PhotoNotFoundMessage);

    private static EntityTagHeaderValue Tag(string value) => new($"\"{value}\"");
}
