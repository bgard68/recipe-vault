using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Options;
using RecipeVault.Application;

namespace RecipeVault.WebApi.Auth;

/// <summary>
/// Signs every request in as <see cref="LocalDevUser"/> when <see cref="LocalDevAuthGate"/> allows
/// it, and otherwise authenticates nobody (the request stays anonymous). Requests carrying a
/// bearer token never reach this handler while Entra is configured; see
/// <see cref="AuthenticationSetup"/>. Headers such as <c>x-ms-client-principal</c> are not read.
/// </summary>
public sealed class LocalDevAuthenticationHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory logger,
    UrlEncoder encoder,
    LocalDevAuthGate gate)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    public const string IdentityProvider = "local-dev";

    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (!gate.IsEnabled)
        {
            return Task.FromResult(AuthenticateResult.NoResult());
        }

        var identity = new ClaimsIdentity(
            [
                new Claim(ClientUser.ObjectIdClaim, LocalDevUser.UserId),
                new Claim(ClientUser.EmailClaim, LocalDevUser.Email),
                new Claim(ClientUser.NameClaim, LocalDevUser.DisplayName),
            ],
            authenticationType: IdentityProvider);
        var ticket = new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme.Name);
        return Task.FromResult(AuthenticateResult.Success(ticket));
    }
}
