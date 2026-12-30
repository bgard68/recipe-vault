using System.Runtime.ExceptionServices;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;

namespace RecipeVault.WebApi.Auth;

/// <summary>
/// Identity comes from exactly two places:
/// <list type="number">
/// <item>A Microsoft Entra External ID access token (RS256, issuer, audience, lifetime and the
/// delegated scope <see cref="EntraOptions.EffectiveRequiredScope"/> checked;
/// signing keys fetched, cached and rotated by the framework's OIDC configuration manager).</item>
/// <item>The local development bypass, only where <see cref="LocalDevAuthGate"/> allows it.</item>
/// </list>
/// A request with a bearer token while Entra is configured is judged by the token alone: an invalid
/// token is anonymous, never a fall-through to the bypass. Everything is read from configuration
/// when first used, so the final configuration (including test overrides) decides.
/// </summary>
public static class AuthenticationSetup
{
    public const string SelectorScheme = "RecipeVault";
    public const string LocalDevScheme = "LocalDev";

    /// <summary>The identity type of a verified Entra token, reported as <c>identityProvider</c>.</summary>
    public const string EntraIdentityProvider = "entra-external-id";

    /// <summary>
    /// The longest one request for the tenant's metadata may take; the library's own limit is 60 seconds.
    /// A signed-in request can wait for two of them (the handler's, then the one in
    /// <c>OnAuthenticationFailed</c>), and the web app gives up after 30 seconds
    /// (API_ATTEMPT_TIMEOUT_MS in src/api/retryPolicy.ts), so this leaves it 10 to hear of the outage.
    /// That is for one request on its own: with no metadata cached yet, the library lets requests that
    /// come at once ask one after the other, so the later ones wait longer.
    /// </summary>
    internal static readonly TimeSpan MetadataTimeout = TimeSpan.FromSeconds(10);

    public static IServiceCollection AddRecipeVaultAuthentication(this IServiceCollection services)
    {
        services.AddOptions<EntraOptions>().BindConfiguration(EntraOptions.SectionName);
        services.AddSingleton<LocalDevAuthGate>();

        services.AddOptions<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme)
            .Configure<IOptions<EntraOptions>>((jwt, entra) => ConfigureEntra(jwt, entra.Value));

        services.AddAuthentication(SelectorScheme)
            .AddPolicyScheme(SelectorScheme, displayName: null, policy => policy.ForwardDefaultSelector = SelectScheme)
            .AddJwtBearer()
            .AddScheme<AuthenticationSchemeOptions, LocalDevAuthenticationHandler>(LocalDevScheme, displayName: null, configureOptions: null);

        return services;
    }

    private static string SelectScheme(HttpContext context)
    {
        var entra = context.RequestServices.GetRequiredService<IOptions<EntraOptions>>().Value;
        return entra.IsConfigured && HasBearerToken(context.Request)
            ? JwtBearerDefaults.AuthenticationScheme
            : LocalDevScheme;
    }

    private static bool HasBearerToken(HttpRequest request)
    {
        var header = request.Headers.Authorization.ToString();
        return header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) &&
               !string.IsNullOrWhiteSpace(header["Bearer ".Length..]);
    }

    private static void ConfigureEntra(JwtBearerOptions jwt, EntraOptions entra)
    {
        if (!entra.IsConfigured)
        {
            return;
        }

        var authority = entra.NormalizedAuthority;
        var requiredScope = entra.EffectiveRequiredScope;
        jwt.Authority = authority;
        jwt.BackchannelTimeout = MetadataTimeout;
        jwt.MapInboundClaims = false;
        jwt.TokenValidationParameters = new TokenValidationParameters
        {
            // The issuer from the tenant's discovery document is accepted as well: the handler adds
            // it to ValidIssuers itself.
            ValidateIssuer = true,
            ValidIssuers = [authority, authority + "/"],
            ValidateAudience = true,
            ValidAudiences = entra.AllowedAudiences,
            ValidateLifetime = true,
            RequireExpirationTime = true,
            ClockSkew = TimeSpan.FromSeconds(60),
            RequireSignedTokens = true,
            ValidAlgorithms = [SecurityAlgorithms.RsaSha256],
            AuthenticationType = EntraIdentityProvider,
        };
        jwt.Events = new JwtBearerEvents
        {
            OnAuthenticationFailed = async context =>
            {
                // A bad token (malformed, unsigned, expired, wrong issuer or audience) fails with a
                // SecurityToken*Exception, and the caller is simply not signed in (401). An Entra
                // outage must not look like that: it has to be the logged, generic 500 the original
                // API gave. Anything that is not a token problem is therefore rethrown unchanged.
                if (!IsTokenProblem(context.Exception))
                {
                    ExceptionDispatchInfo.Capture(context.Exception).Throw();
                }

                // The token handler swallows a failed metadata fetch and then reports "signing key
                // not found". Ask the configuration manager directly: with metadata cached (the
                // normal case, and the stale-if-error case) this returns at once and the 401
                // stands; with nothing cached and the tenant unreachable it throws, which becomes
                // the 500.
                if (context.Exception is SecurityTokenSignatureKeyNotFoundException &&
                    context.Options.ConfigurationManager is { } metadata)
                {
                    await metadata.GetConfigurationAsync(context.HttpContext.RequestAborted);
                }
            },
            OnTokenValidated = context =>
            {
                var principal = context.Principal;
                if (string.IsNullOrEmpty(principal?.FindFirst(ClientUser.ObjectIdClaim)?.Value) &&
                    string.IsNullOrEmpty(principal?.FindFirst(ClientUser.SubjectClaim)?.Value))
                {
                    context.Fail("The token has neither an oid nor a sub claim.");
                }
                else if (!HasScope(principal, requiredScope))
                {
                    // Not an access token for this API (an ID token, or a token for another scope
                    // with an accepted audience): the caller is not signed in to the API, so 401.
                    context.Fail("The token does not carry the API's delegated scope.");
                }

                return Task.CompletedTask;
            },
        };
    }

    /// <summary>
    /// Whether one of the principal's <c>scp</c> claims, split on spaces, is exactly
    /// <paramref name="requiredScope"/> (ordinal, as Entra issues it).
    /// </summary>
    internal static bool HasScope(System.Security.Claims.ClaimsPrincipal? principal, string requiredScope) =>
        principal is not null &&
        principal.FindAll(ScopeClaim).Any(claim =>
            claim.Value.Split(' ', StringSplitOptions.RemoveEmptyEntries).Contains(requiredScope, StringComparer.Ordinal));

    /// <summary>The delegated-scope claim of an Entra access token (inbound claim mapping is off).</summary>
    internal const string ScopeClaim = "scp";

    private static bool IsTokenProblem(Exception exception) =>
        exception is SecurityTokenException or SecurityTokenArgumentException;
}
