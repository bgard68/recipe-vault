using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Testing;
using Microsoft.Extensions.Options;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>No test host uses the data protection keys of the machine it runs on (<see cref="KeysInMemory"/>).</summary>
public sealed class KeysInMemoryTests
{
    [Fact]
    public void The_shared_set_up_makes_its_keys_in_memory_and_logs_no_warning_about_them()
    {
        using var api = TestApi.LocalDev();

        AssertKeysInMemory(api.Services);
    }

    [Fact]
    public void An_app_started_without_the_shared_set_up_does_so_too()
    {
        var unused = Path.Combine(Path.GetTempPath(), "rv-unused-" + Guid.NewGuid().ToString("N"), "recipes.json");
        using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(host =>
        {
            host.UseEnvironment("Production");
            host.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Cosmos:Endpoint"] = "",
                ["WEBSITE_SITE_NAME"] = "",
                ["LocalStore:FilePath"] = unused,
            }));
            host.ConfigureServices(services => services.AddLogging(logging => logging.AddFakeLogging()));
        });

        AssertKeysInMemory(factory.Services);
    }

    private static void AssertKeysInMemory(IServiceProvider services)
    {
        var repository = services.GetRequiredService<IOptions<KeyManagementOptions>>().Value.XmlRepository;

        // The host has made its key already: it does so when it starts.
        Assert.NotEmpty(Assert.IsType<KeysInMemory.Repository>(repository).GetAllElements());
        Assert.DoesNotContain(
            services.GetFakeLogCollector().GetSnapshot(),
            r => r.Level >= LogLevel.Warning && r.Category!.Contains("DataProtection", StringComparison.Ordinal));
    }
}
