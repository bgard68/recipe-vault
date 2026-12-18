namespace RecipeVault.Application;

/// <summary>
/// The single user of local development (the auth bypass signs everyone in as this user, and the
/// local file store seeds its sample recipes for it). Also what the frontend's local preview
/// mode expects.
/// </summary>
public static class LocalDevUser
{
    public const string UserId = "local-dev-user";
    public const string Email = "local@recipevault.localhost";
    public const string DisplayName = "Local Kitchen";
}
