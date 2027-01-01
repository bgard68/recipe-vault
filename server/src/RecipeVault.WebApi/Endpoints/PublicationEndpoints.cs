using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Options;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Photos;
using RecipeVault.Domain.Recipes;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Hosting;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// /api/publications and /api/recipes/{id}/publication: what the site's owner makes public. Every route
/// is for that one account only (<see cref="AuthorizationSetup.PublishingOwnerPolicy"/>). Which of the
/// app's own recipes those stand for is in <see cref="BuiltInLinkEndpoints"/>.
/// </summary>
internal static class PublicationEndpoints
{
    /// <summary>
    /// Largest body accepted for publishing: the notes are sent along, and JSON may take six bytes for
    /// each of their <see cref="RecipeRules.MaxNotesLength"/> characters.
    /// </summary>
    public const int MaxBodyBytes = RecipeEndpoints.MaxImportBodyBytes;

    /// <summary>Largest body accepted for a change of places: it only carries two flags.</summary>
    public const int MaxPlacesBodyBytes = 1024;

    public const string InvalidPlacesMessage = "Expected { \"inDemo\": true or false, \"forNewAccounts\": true or false }.";

    public static readonly string InvalidChoicesMessage =
        "Expected { \"inDemo\": true or false, \"forNewAccounts\": true or false, "
        + $"\"notes\": text of up to {RecipeRules.MaxNotesLength} characters or null, \"photo\": the photo's hash or null }}, "
        + "and, if wanted, \"appPhoto\": true or false.";

    private const string Route = "/api/recipes/{id}/publication";

    public static IServiceCollection AddRecipeVaultPublishing(this IServiceCollection services)
    {
        services.AddOptions<PublishingOptions>().BindConfiguration(PublishingOptions.SectionName);
        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptionsMonitor<PublishingOptions>>();
            return new PublishingOwner(() => options.CurrentValue.OwnerUserId);
        });
        services.AddSingleton<IAuthorizationHandler, PublishingOwnerHandler>();
        services.AddSingleton<PublicRecipeCache>();
        services.AddSingleton<PublicPhotoCache>();
        services.AddSingleton<PublicSamples>();
        services.AddSingleton<PublicationRemovalService>();
        services.AddSingleton<PublicationLeftovers>();
        services.AddSingleton<PublicationService>();
        services.AddSingleton<PublishedRecipeRemovalService>();
        services.AddRecipeVaultBuiltInLinks();
        return services;
    }

    public static IEndpointRouteBuilder MapPublicationEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/publications", ListAsync).RequireAuthorization(AuthorizationSetup.PublishingOwnerPolicy);

        // It can write a picture, so it shares the budget for saving those.
        app.MapPut(Route, PublishAsync)
            .RequireAuthorization(AuthorizationSetup.PublishingOwnerPolicy)
            .RequireJsonBody()
            .RequireRateLimiting(RateLimitingSetup.PhotoPolicy);

        // It writes the picture again with the publication, so it shares that budget too.
        app.MapPut(Route + "/places", ChangePlacesAsync)
            .RequireAuthorization(AuthorizationSetup.PublishingOwnerPolicy)
            .RequireJsonBody()
            .RequireRateLimiting(RateLimitingSetup.PhotoPolicy);
        app.MapDelete(Route, RemoveAsync).WithMetadata(new NeverRefused()).RequireAuthorization(AuthorizationSetup.PublishingOwnerPolicy);
        return app.MapBuiltInLinkEndpoints();
    }

    private static async Task<IResult> ListAsync(
        HttpContext context, PublicationService publications, BuiltInLinkService links, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var listed = await publications.ListAsync(user.UserId, cancellationToken);
        var linked = await links.ListAsync(user.UserId, cancellationToken);
        return Results.Json(new
        {
            publications = listed.Select(PublicationAnswer.From).ToList(),
            limit = PublicationLimits.MaxPublications,
            newAccountsLimit = PublicationLimits.MaxForNewAccounts,
            photosLimit = PublicationLimits.MaxPhotos,
            builtIns = BuiltInLinkAnswer.ListOf(linked),
        });
    }

    private static async Task<IResult> PublishAsync(
        string id, HttpContext context, PublicationService publications, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var body = await JsonBodyReader.ReadAsync(context.Request, MaxBodyBytes, cancellationToken);
        if (!body.IsOk)
        {
            return body.Error;
        }

        if (ChoicesOf(body.Body) is not { } choices)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, InvalidChoicesMessage);
        }

        return ToResult(await publications.PublishAsync(user.UserId, id, choices, cancellationToken));
    }

    /// <summary>Changes only where the recipe is public; what the public sees of it stays as it is.</summary>
    private static async Task<IResult> ChangePlacesAsync(
        string id, HttpContext context, PublicationService publications, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var body = await JsonBodyReader.ReadAsync(context.Request, MaxPlacesBodyBytes, cancellationToken);
        if (!body.IsOk)
        {
            return body.Error;
        }

        return body.Body.ValueKind == JsonValueKind.Object
            && Flag(body.Body, "inDemo") is { } inDemo
            && Flag(body.Body, "forNewAccounts") is { } forNewAccounts
                ? ToResult(await publications.ChangePlacesAsync(user.UserId, id, inDemo, forNewAccounts, cancellationToken))
                : ApiResults.Error(StatusCodes.Status400BadRequest, InvalidPlacesMessage);
    }

    private static IResult ToResult(RecipeResult<PublicationState> result) => result.Status switch
    {
        RecipeResultStatus.Ok => Results.Json(PublicationAnswer.From(result.Value!)),
        RecipeResultStatus.NotFound => ApiResults.RecipeNotFound(),
        RecipeResultStatus.Conflict => ApiResults.Error(StatusCodes.Status409Conflict, result.Error!),
        RecipeResultStatus.LimitReached => LimitReached(result.Error!),
        _ => ApiResults.Error(StatusCodes.Status400BadRequest, result.Error!),
    };

    /// <summary>
    /// Every limit has a code but the one on a single recipe: that answer is older than the codes and stays
    /// what it was (PublicationEndpointTests), so a 422 without a code is that one.
    /// </summary>
    private static IResult LimitReached(string message) =>
        message != PublicationLimits.TooLargeMessage && PublicationLimits.CodeOf(message) is { } code
            ? ApiResults.LimitReached(message, code)
            : ApiResults.Error(StatusCodes.Status422UnprocessableEntity, message);

    /// <summary>204 once the recipe is not public, also when it was not before.</summary>
    private static async Task<IResult> RemoveAsync(
        string id, HttpContext context, PublicationRemovalService publications, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        await publications.RemoveAsync(user.UserId, id, cancellationToken);
        return Results.NoContent();
    }

    /// <summary>
    /// The choices, or null when one is missing, of another type or longer than it can be. None has a
    /// default: what somebody did not say must not decide what becomes public. Only <c>appPhoto</c> may be
    /// left out, by a web app from before it: nothing of the owner's goes out with it.
    /// </summary>
    private static PublicationChoices? ChoicesOf(JsonElement body) =>
        body.ValueKind == JsonValueKind.Object
        && Flag(body, "inDemo") is { } inDemo
        && Flag(body, "forNewAccounts") is { } forNewAccounts
        && TryText(body, "notes", RecipeRules.MaxNotesLength, out var notes)
        && TryText(body, "photo", JpegPhoto.HashLength, out var photo)
        && (body.TryGetProperty("appPhoto", out _) ? Flag(body, "appPhoto") : false) is { } appPhoto
            ? new PublicationChoices(inDemo, forNewAccounts, notes, photo) { AppPhoto = appPhoto }
            : null;

    /// <summary>False when it is missing, neither text nor null, or too long.</summary>
    private static bool TryText(JsonElement body, string name, int maxLength, out string? text)
    {
        text = null;
        if (!body.TryGetProperty(name, out var value) || value.ValueKind is not (JsonValueKind.String or JsonValueKind.Null))
        {
            return false;
        }

        text = value.GetString();
        return text is null || text.Length <= maxLength;
    }

    private static bool? Flag(JsonElement body, string name) =>
        body.TryGetProperty(name, out var value) && value.ValueKind is JsonValueKind.True or JsonValueKind.False
            ? value.GetBoolean()
            : null;

    /// <summary>A publication as its owner sees it. Their user id is left out here too: nothing needs it.</summary>
    private sealed record PublicationAnswer(
        string RecipeId,
        string PublicId,
        string Title,
        bool InDemo,
        bool ForNewAccounts,
        bool IncludesNotes,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Photo,
        string PublishedAt,
        bool Changed,
        bool NotesChanged,
        bool PhotoChanged)
    {
        /// <summary>True, or null and so left out: an answer without it is what it was before there was one.</summary>
        public bool? AppPhoto { get; private init; }

        public static PublicationAnswer From(PublicationState state) => new(
            state.Publication.RecipeId,
            state.Publication.PublicId,
            state.Publication.Content.Title,
            state.Publication.InDemo,
            state.Publication.ForNewAccounts,
            state.Publication.IncludesNotes,
            state.Publication.Content.Photo,
            state.Publication.PublishedAt,
            state.Changed,
            state.NotesChanged,
            state.PhotoChanged)
        {
            AppPhoto = state.Publication.AppPhoto ? true : null,
        };
    }
}
