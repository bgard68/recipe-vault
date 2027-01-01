using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Testing;
using RecipeVault.Infrastructure;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The whole app with its own stores, as on App Service: with an unclear or unsafe database it does
/// not start, and with the settings the live app had before <c>Database:Provider</c> it does.
/// </summary>
public sealed class DatabaseProviderStartupTests
{
    private const string Password = "made-up-password";
    private const string Endpoint = "https://localhost:1/";
    private const string Connection = $"Host=db.example;Username=u;Password={Password};SSL Mode=VerifyFull;Channel Binding=Require";

    private static WebApplicationFactory<Program> App(string? provider, string? connection) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(host =>
        {
            host.UseEnvironment("Production");
            host.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["LocalDevAuth:Enabled"] = "false",
                ["Entra:Authority"] = "",
                ["Entra:ClientId"] = "",
                ["Entra:ApiAudience"] = "",
                ["Cosmos:Endpoint"] = Endpoint,
                ["WEBSITE_SITE_NAME"] = "made-up-site",
                ["Database:Provider"] = provider,
                ["Postgres:ConnectionString"] = connection,
            }));
            host.ConfigureServices(services =>
            {
                // The background store checks would ask the made-up Cosmos DB for an answer.
                services.RemoveAll<IHostedService>();
                services.AddLogging(logging => logging.AddFakeLogging());
            });
        });

    [Theory]
    [InlineData("Postgress", Connection, DatabaseSelection.UnknownProviderMessage)]
    [InlineData(null, Connection, DatabaseSelection.MissingProviderMessage)]
    [InlineData("Postgres", "", DatabaseSelection.MissingConnectionStringMessage)]
    [InlineData("LocalFile", "", DependencyInjection.LocalStoreOnAppServiceMessage)]
    [InlineData("Postgres", $"Host=db.example;Username=u;Password={Password};SSL Mode=Require", PostgresConnectionCheck.WeakTransportMessage)]
    [InlineData("Postgres", $"postgresql://u:{Password}@db.example/d", PostgresConnectionCheck.UnreadableMessage)]
    public void On_app_service_an_unclear_or_unsafe_database_stops_start_up(string? provider, string connection, string message)
    {
        using var factory = App(provider, connection);

        var error = Assert.Throws<InvalidOperationException>(() => factory.CreateClient());

        Assert.Equal(message, error.Message);
        Assert.DoesNotContain(Password, error.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(null, 1)]
    [InlineData("Cosmos", 0)]
    public async Task On_app_service_cosmos_starts_with_and_without_the_setting_and_warns_without_it(string? provider, int warnings)
    {
        using var factory = App(provider, "");
        using var client = factory.CreateClient();

        var health = await client.GetStringAsync(new Uri("/api/health", UriKind.Relative));

        Assert.Contains("\"storage\":\"cosmos\"", health, StringComparison.Ordinal);
        Assert.Equal(
            warnings,
            factory.Services.GetFakeLogCollector().GetSnapshot()
                .Count(entry => entry.Level == LogLevel.Warning && entry.Message.Contains("Database:Provider", StringComparison.Ordinal)));
    }
}
