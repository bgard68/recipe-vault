using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Policy;

namespace RecipeVault.WebApi.Auth;

/// <summary>
/// Sign-in is required by default: every endpoint not explicitly marked <c>AllowAnonymous</c> is
/// covered by <see cref="SignedInUserPolicy"/> (the fallback policy), so a new endpoint that
/// forgets to check the user is refused rather than open. Refusals are written in the API's own
/// JSON error shape by <see cref="JsonAuthorizationResultHandler"/>.
/// </summary>
public static class AuthorizationSetup
{
    /// <summary>An authenticated principal that is also a usable user (has an oid or sub claim).</summary>
    public static AuthorizationPolicy SignedInUserPolicy { get; } = new AuthorizationPolicyBuilder()
        .RequireAuthenticatedUser()
        .RequireAssertion(context => ClientUser.From(context.User).IsAuthenticated)
        .Build();

    /// <summary>
    /// The name of the policy for the one account that may publish. It holds everything the fallback
    /// policy does as well, because an endpoint that names a policy is not covered by the fallback.
    /// </summary>
    public const string PublishingOwnerPolicy = "publishing-owner";

    public static IServiceCollection AddRecipeVaultAuthorization(this IServiceCollection services)
    {
        services.AddAuthorizationBuilder()
            .SetFallbackPolicy(SignedInUserPolicy)
            .AddPolicy(PublishingOwnerPolicy, policy => policy.Combine(SignedInUserPolicy).AddRequirements(new PublishingOwnerRequirement()));
        services.AddSingleton<IAuthorizationMiddlewareResultHandler, JsonAuthorizationResultHandler>();
        return services;
    }
}
