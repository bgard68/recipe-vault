using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Policy;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Auth;

/// <summary>
/// Endpoint metadata: the 401 message for that endpoint when the caller is not signed in, in place
/// of <see cref="ApiResults.AuthenticationRequiredMessage"/>.
/// </summary>
public sealed record UnauthenticatedMessage(string Message);

/// <summary>
/// Writes authorization refusals as the API's <c>{ "error": "..." }</c> JSON instead of running a
/// scheme challenge: 401 with the endpoint's <see cref="UnauthenticatedMessage"/> (or the default
/// message) when not signed in, 403 when signed in but refused. Success goes to the framework's
/// default handler.
/// </summary>
internal sealed class JsonAuthorizationResultHandler : IAuthorizationMiddlewareResultHandler
{
    public const string ForbiddenMessage = "You do not have access to this resource.";

    private readonly AuthorizationMiddlewareResultHandler _default = new();

    public Task HandleAsync(
        RequestDelegate next,
        HttpContext context,
        AuthorizationPolicy policy,
        PolicyAuthorizationResult authorizeResult)
    {
        // The policy evaluator reports Forbidden whenever the identity is authenticated. One that
        // is authenticated but has no user id (no oid or sub) is still "not signed in" to this
        // API, as it always was, so it gets the 401 too.
        if (authorizeResult.Challenged || (authorizeResult.Forbidden && !ClientUser.From(context.User).IsAuthenticated))
        {
            var message = context.GetEndpoint()?.Metadata.GetMetadata<UnauthenticatedMessage>()?.Message
                ?? ApiResults.AuthenticationRequiredMessage;
            return ApiResults.Error(StatusCodes.Status401Unauthorized, message).ExecuteAsync(context);
        }

        if (authorizeResult.Forbidden)
        {
            return ApiResults.Error(StatusCodes.Status403Forbidden, ForbiddenMessage).ExecuteAsync(context);
        }

        return _default.HandleAsync(next, context, policy, authorizeResult);
    }
}
