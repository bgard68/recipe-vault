using System.Globalization;
using System.Security.Claims;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.WebApi.Auth;

/// <summary>
/// The signed-in user as the frontend sees it (<c>user</c> in /api/auth/me and /api/recipes).
/// Built only from an authenticated principal: a verified Entra token or the local dev bypass.
/// </summary>
public sealed record ClientUser(
    string UserId,
    string Email,
    string DisplayName,
    string IdentityProvider,
    string? TokenExpiresAt,
    bool IsAuthenticated)
{
    public const string ObjectIdClaim = "oid";
    public const string SubjectClaim = "sub";
    public const string EmailClaim = "email";
    public const string NameClaim = "name";

    public static ClientUser Anonymous { get; } = new(string.Empty, string.Empty, "Guest", "none", null, false);

    public static ClientUser From(ClaimsPrincipal principal)
    {
        if (principal.Identity is not { IsAuthenticated: true } identity)
        {
            return Anonymous;
        }

        var userId = Claim(principal, ObjectIdClaim) ?? Claim(principal, SubjectClaim);
        if (userId is null)
        {
            // EntraJwtBearer refuses such tokens already; never treat an id-less principal as a user.
            return Anonymous;
        }

        var email = Claim(principal, EmailClaim)
            ?? Claim(principal, "preferred_username")
            ?? Claim(principal, "emails")
            ?? string.Empty;
        var displayName = Claim(principal, NameClaim)
            ?? (email.Split('@')[0] is { Length: > 0 } localPart ? localPart : "Chef");

        return new ClientUser(
            userId,
            email,
            displayName,
            identity.AuthenticationType ?? "none",
            ExpiryOf(principal),
            IsAuthenticated: true);
    }

    private static string? Claim(ClaimsPrincipal principal, string type) =>
        principal.FindFirst(type)?.Value is { Length: > 0 } value ? value : null;

    private static string? ExpiryOf(ClaimsPrincipal principal) =>
        long.TryParse(Claim(principal, "exp"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var seconds)
            ? IsoTimestamp.Format(DateTimeOffset.FromUnixTimeSeconds(seconds))
            : null;
}
