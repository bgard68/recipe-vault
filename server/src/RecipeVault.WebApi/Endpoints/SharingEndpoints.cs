using System.Text.Json;
using Microsoft.Extensions.Options;
using RecipeVault.Application.Sharing;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// /api/recipes/{id}/share, the signed-in owner's switch for a recipe's link; /api/shares, which turns
/// off all of the owner's links; and /api/shared, which opens a link without a sign-in. The link's
/// token travels only in bodies: never in a path or query, which reach logs and telemetry.
/// </summary>
internal static class SharingEndpoints
{
    /// <summary>Largest body accepted for opening a link: it only carries the 43-character token.</summary>
    public const int MaxSharedBodyBytes = 1024;

    public const string LinkNotFoundMessage = "This link does not work. It may have been turned off.";
    public const string SharingDisabledMessage = "Sharing is turned off for now.";

    public static IServiceCollection AddRecipeVaultSharing(this IServiceCollection services)
    {
        services.AddOptions<SharingOptions>()
            .BindConfiguration(SharingOptions.SectionName)
            .Configure<IConfiguration>((options, configuration) => options.BlockedLinksInParts = configuration
                .GetSection(SharingOptions.SectionName)
                .GetSection(nameof(SharingOptions.BlockedLinks))
                .GetChildren()
                .Any());
        services.AddSingleton<RecipeSharingService>();
        services.AddSingleton<RecipeDeletionService>();
        services.AddSingleton<SampleRestoreService>();
        services.AddSingleton<SharedRecipeReader>();
        return services;
    }

    public static IEndpointRouteBuilder MapSharingEndpoints(this IEndpointRouteBuilder app)
    {
        var logger = app.ServiceProvider.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(SharingEndpoints));
        var settings = app.ServiceProvider.GetRequiredService<IOptions<SharingOptions>>().Value;
        foreach (var problem in settings.Problems())
        {
            logger.LogWarning("{Problem}.", problem);
        }

        if (settings.BlockedLinkCount > 0)
        {
            logger.LogInformation("Shared links blocked by Sharing:BlockedLinks: {Count}.", settings.BlockedLinkCount);
        }

        // Sign-in is required by the fallback policy (AuthorizationSetup).
        app.MapGet("/api/recipes/{id}/share", GetAsync);
        app.MapPost("/api/recipes/{id}/share", TurnOnAsync).AddEndpointFilter(RefuseOtherContentAsync).WithMetadata(new UncompressedResponse());
        app.MapDelete("/api/recipes/{id}/share", TurnOffAsync).WithMetadata(new NeverRefused());

        // Several store writes per link the user has, so it shares the import budget, as
        // DELETE /api/me/data does. Like turning one link off, it works while sharing is off.
        app.MapDelete("/api/shares", TurnOffAllAsync).WithMetadata(new NeverRefused()).RequireRateLimiting(RateLimitingSetup.ImportPolicy);

        // Shows a user's data without a sign-in, to whoever has the link. Only the public recipes
        // (PublicRecipeEndpoints) do so too, and to anyone.
        app.MapPost("/api/shared", OpenAsync)
            .AllowAnonymous()
            .RequireJsonBody()
            .WithMetadata(new DailyByteLimit(DailyByteKind.Shared))
            .RequireRateLimiting(RateLimitingSetup.SharedPolicy);
        return app;
    }

    /// <summary>For a recipe that is not the caller's: false, the same as for one that does not exist.</summary>
    private static async Task<IResult> GetAsync(string id, HttpContext context, RecipeSharingService sharing, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        return Results.Json(new { shared = await sharing.IsSharedAsync(user.UserId, id, cancellationToken) });
    }

    private static async Task<IResult> TurnOnAsync(
        string id,
        HttpContext context,
        RecipeSharingService sharing,
        IOptionsMonitor<SharingOptions> options,
        CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        if (!options.CurrentValue.IsOn(out _))
        {
            return ApiResults.Error(StatusCodes.Status403Forbidden, SharingDisabledMessage);
        }

        var result = await sharing.TurnOnAsync(user.UserId, id, cancellationToken);
        return result.Status switch
        {
            ShareLinkStatus.Created => Results.Json(new { token = result.Token }),
            ShareLinkStatus.NotFound => ApiResults.RecipeNotFound(),
            _ => ApiResults.Error(StatusCodes.Status409Conflict, RecipeSharingService.ConflictMessage),
        };
    }

    private static async Task<IResult> TurnOffAsync(string id, HttpContext context, RecipeSharingService sharing, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        await sharing.TurnOffAsync(user.UserId, id, cancellationToken);
        return Results.NoContent();
    }

    /// <summary>204 once none of the user's links works, also when there were none.</summary>
    private static async Task<IResult> TurnOffAllAsync(HttpContext context, RecipeSharingService sharing, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        await sharing.TurnOffAllAsync(user.UserId, cancellationToken);
        return Results.NoContent();
    }

    /// <summary>
    /// One 404 for everything that is not a working link, a body that holds no readable token included,
    /// so the answer says nothing about why. A link the site's owner has blocked is refused before the
    /// store is read, as a malformed one is, so it also works while the store is down.
    /// </summary>
    private static async Task<IResult> OpenAsync(
        HttpContext context,
        SharedRecipeReader reader,
        IOptionsMonitor<SharingOptions> options,
        CancellationToken cancellationToken)
    {
        var settings = options.CurrentValue;
        if (settings.IsOn(out var reportEmail))
        {
            var body = await JsonBodyReader.ReadAsync(context.Request, MaxSharedBodyBytes, cancellationToken);
            if (body.IsOk
                && TokenOf(body.Body) is { } token
                && !settings.IsBlocked(token)
                && await reader.ReadAsync(token, cancellationToken) is { } recipe)
            {
                return Results.Json(new { recipe, reportEmail });
            }
        }

        return ApiResults.Error(StatusCodes.Status404NotFound, LinkNotFoundMessage);
    }

    /// <summary>
    /// Turning sharing on takes no body. One that is sent anyway must be JSON, as everywhere in this
    /// API, which keeps out another site's form where no token is needed (see <see cref="JsonContentType"/>).
    /// </summary>
    private static ValueTask<object?> RefuseOtherContentAsync(EndpointFilterInvocationContext invocation, EndpointFilterDelegate next)
    {
        var request = invocation.HttpContext.Request;
        return request.ContentType is null || request.HasJsonContentType()
            ? next(invocation)
            : ValueTask.FromResult<object?>(
                ApiResults.Error(StatusCodes.Status415UnsupportedMediaType, JsonContentType.UnsupportedMessage));
    }

    private static string? TokenOf(JsonElement body) =>
        body.ValueKind == JsonValueKind.Object
        && body.TryGetProperty("token", out var token)
        && token.ValueKind == JsonValueKind.String
            ? token.GetString()
            : null;
}
