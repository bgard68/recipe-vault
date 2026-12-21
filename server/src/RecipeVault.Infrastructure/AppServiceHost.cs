using Microsoft.Extensions.Configuration;

namespace RecipeVault.Infrastructure;

/// <summary>
/// Whether the app is running on Azure App Service: <c>WEBSITE_SITE_NAME</c> is set by the
/// platform on every hosted instance and never by a developer's machine or the tests. The one
/// place this is decided, for every safeguard that must not hold on a hosted deployment (the
/// local sign-in bypass, the local file store) and for the forwarded-header check.
/// </summary>
public static class AppServiceHost
{
    /// <summary>The setting App Service sets to the site's name.</summary>
    public const string SiteNameSetting = "WEBSITE_SITE_NAME";

    /// <summary>True when <paramref name="siteName"/> (the value of <see cref="SiteNameSetting"/>) is set.</summary>
    public static bool IsHosted(string? siteName) => !string.IsNullOrWhiteSpace(siteName);

    /// <summary>True when <paramref name="configuration"/> carries <see cref="SiteNameSetting"/>.</summary>
    public static bool IsHosted(IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        return IsHosted(configuration[SiteNameSetting]);
    }
}
