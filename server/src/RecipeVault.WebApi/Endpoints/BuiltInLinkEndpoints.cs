using System.Text.Json;
using System.Text.Json.Serialization;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// /api/publications/built-ins: which of the site owner's recipes stand for the ones that come with the
/// app, and which of those are turned off. For that one account only. <see cref="PublicationEndpoints"/>
/// registers and maps this, and lists the links.
/// </summary>
internal static class BuiltInLinkEndpoints
{
    /// <summary>Largest body accepted: enough for a change to every link an ordinary owner has.</summary>
    public const int MaxBodyBytes = 64 * 1024;

    public static IServiceCollection AddRecipeVaultBuiltInLinks(this IServiceCollection services) =>
        services.AddSingleton<BuiltInLinkService>();

    public static IEndpointRouteBuilder MapBuiltInLinkEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPut("/api/publications/built-ins", ChangeAsync)
            .RequireAuthorization(AuthorizationSetup.PublishingOwnerPolicy)
            .RequireJsonBody();
        return app;
    }

    /// <summary>All the changes or none. The same request again is harmless, and finishes one that failed half-way.</summary>
    private static async Task<IResult> ChangeAsync(HttpContext context, BuiltInLinkService links, CancellationToken cancellationToken)
    {
        var user = ClientUser.SignedIn(context.User);
        var body = await JsonBodyReader.ReadAsync(context.Request, MaxBodyBytes, cancellationToken);
        if (!body.IsOk)
        {
            return body.Error;
        }

        if (ChangesOf(body.Body) is not { } changes)
        {
            return ApiResults.Error(StatusCodes.Status400BadRequest, BuiltInLinkRules.InvalidChangesMessage);
        }

        var result = await links.ChangeAsync(user.UserId, changes, cancellationToken);
        return result.Status switch
        {
            RecipeResultStatus.Ok => Results.Json(new { builtIns = BuiltInLinkAnswer.ListOf(result.Value!) }),
            RecipeResultStatus.NotFound => ApiResults.RecipeNotFound(),
            RecipeResultStatus.Conflict => ApiResults.Error(StatusCodes.Status409Conflict, result.Error!),
            _ => ApiResults.Error(StatusCodes.Status400BadRequest, result.Error!),
        };
    }

    /// <summary>
    /// The changes, or null when something is missing or of another type. Whether the values are allowed is
    /// for <see cref="BuiltInLinkRules"/>, which the service asks.
    /// </summary>
    private static List<BuiltInLinkChange>? ChangesOf(JsonElement body)
    {
        if (body.ValueKind != JsonValueKind.Object
            || !body.TryGetProperty("changes", out var list)
            || list.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        var changes = new List<BuiltInLinkChange>();
        foreach (var entry in list.EnumerateArray())
        {
            if (ChangeOf(entry) is not { } change)
            {
                return null;
            }

            changes.Add(change);
        }

        return changes;
    }

    /// <summary>
    /// What is left out stays as it is. Null says something only for <c>recipeId</c>, where it unlinks;
    /// elsewhere it is refused, rather than taken for "leave it" or for "remove it".
    /// </summary>
    private static BuiltInLinkChange? ChangeOf(JsonElement entry)
    {
        if (entry.ValueKind != JsonValueKind.Object
            || !entry.TryGetProperty("builtInId", out var builtInId)
            || builtInId.ValueKind != JsonValueKind.String)
        {
            return null;
        }

        var change = new BuiltInLinkChange(builtInId.GetString()!);
        if (entry.TryGetProperty("recipeId", out var recipeId))
        {
            switch (recipeId.ValueKind)
            {
                case JsonValueKind.Null:
                    change = change with { Unlink = true };
                    break;
                case JsonValueKind.String:
                    change = change with { RecipeId = recipeId.GetString() };
                    break;
                default:
                    return null;
            }
        }

        if (entry.TryGetProperty("hidden", out var hidden))
        {
            if (hidden.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            {
                return null;
            }

            change = change with { Hidden = hidden.GetBoolean() };
        }

        if (entry.TryGetProperty("copiedPhoto", out var copiedPhoto))
        {
            if (copiedPhoto.ValueKind != JsonValueKind.String)
            {
                return null;
            }

            change = change with { CopiedPhoto = copiedPhoto.GetString() };
        }

        if (entry.TryGetProperty("keepBoth", out var keepBoth))
        {
            if (keepBoth.ValueKind != JsonValueKind.Array || keepBoth.EnumerateArray().Any(id => id.ValueKind != JsonValueKind.String))
            {
                return null;
            }

            change = change with { KeepBoth = keepBoth.EnumerateArray().Select(id => id.GetString()!).ToList() };
        }

        return change;
    }
}

/// <summary>A link as its owner sees it: always all five fields.</summary>
internal sealed record BuiltInLinkAnswer(
    string BuiltInId,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? RecipeId,
    bool Hidden,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? CopiedPhoto,
    IReadOnlyList<string> KeepBoth)
{
    /// <summary>In the order of the app's ids, so that the same links always give the same answer.</summary>
    public static List<BuiltInLinkAnswer> ListOf(IReadOnlyDictionary<string, BuiltInLink> links) =>
        links.OrderBy(link => link.Key, StringComparer.Ordinal)
            .Select(link => new BuiltInLinkAnswer(
                link.Key, link.Value.RecipeId, link.Value.Hidden, link.Value.CopiedPhoto, link.Value.KeepBoth))
            .ToList();
}
