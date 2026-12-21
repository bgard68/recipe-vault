using RecipeVault.Infrastructure;

namespace RecipeVault.WebApi.Auth;

/// <summary>
/// Decides, once, whether the local development sign-in bypass is on. All three conditions must
/// hold, so a stray <c>LocalDevAuth:Enabled=true</c> on a hosted deployment cannot open the API:
/// the flag itself; the Development environment (never set by the deployment); and no
/// <c>WEBSITE_SITE_NAME</c>, which Azure App Service sets on every hosted instance.
/// </summary>
public sealed class LocalDevAuthGate(IHostEnvironment environment, IConfiguration configuration)
{
    public bool IsEnabled { get; } = IsAllowed(
        environment.IsDevelopment(),
        configuration["LocalDevAuth:Enabled"],
        configuration[AppServiceHost.SiteNameSetting]);

    public static bool IsAllowed(bool isDevelopment, string? enabledSetting, string? azureSiteName) =>
        isDevelopment &&
        bool.TryParse(enabledSetting, out var enabled) && enabled &&
        !AppServiceHost.IsHosted(azureSiteName);
}
