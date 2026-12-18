using Azure.Core;
using Azure.Monitor.OpenTelemetry.AspNetCore;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Sends traces, metrics and logs to Application Insights when
/// <c>APPLICATIONINSIGHTS_CONNECTION_STRING</c> is set, and does nothing otherwise (local runs,
/// tests). With <c>APPLICATIONINSIGHTS_AUTHENTICATION_STRING=Authorization=AAD</c> ingestion is
/// authenticated with Entra ID through the shared credential (the managed identity in Azure),
/// so the resource can have local authentication disabled.
/// </summary>
internal static class TelemetrySetup
{
    public static IServiceCollection AddRecipeVaultTelemetry(
        this IServiceCollection services,
        IConfiguration configuration,
        TokenCredential credential)
    {
        var connectionString = configuration["APPLICATIONINSIGHTS_CONNECTION_STRING"];
        if (string.IsNullOrWhiteSpace(connectionString))
        {
            return services;
        }

        var useEntraAuth = (configuration["APPLICATIONINSIGHTS_AUTHENTICATION_STRING"] ?? string.Empty)
            .Contains("Authorization=AAD", StringComparison.OrdinalIgnoreCase);

        services.AddOpenTelemetry().UseAzureMonitor(monitor =>
        {
            monitor.ConnectionString = connectionString;
            if (useEntraAuth)
            {
                monitor.Credential = credential;
            }
        });

        return services;
    }
}
