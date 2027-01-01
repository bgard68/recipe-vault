using Microsoft.AspNetCore.Authorization;
using RecipeVault.Application.Publishing;

namespace RecipeVault.WebApi.Auth;

/// <summary>The user is the one account that may make recipes public (<see cref="PublishingOwner"/>).</summary>
public sealed class PublishingOwnerRequirement : IAuthorizationRequirement;

/// <summary>Met only by a signed-in user, whatever the setting is: an anonymous caller's id is empty.</summary>
internal sealed class PublishingOwnerHandler(PublishingOwner owner) : AuthorizationHandler<PublishingOwnerRequirement>
{
    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, PublishingOwnerRequirement requirement)
    {
        var user = ClientUser.From(context.User);
        if (user.IsAuthenticated && owner.IsOwner(user.UserId))
        {
            context.Succeed(requirement);
        }

        return Task.CompletedTask;
    }
}
