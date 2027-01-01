using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using RecipeVault.Infrastructure;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The API as it is set up for PostgreSQL, with the stores in memory: for what it does to stay inside the
/// allowance of a hosted database. Nothing here connects to one.
/// </summary>
internal static class UsageApi
{
    /// <summary>Where nothing listens. What is not replaced by a fake needs an address when it is made.</summary>
    private static readonly Dictionary<string, string?> Nowhere = new()
    {
        ["Postgres:ConnectionString"] = "Host=localhost;Port=1;Database=none;Username=nobody;Password=none",
        ["Cosmos:Endpoint"] = "https://localhost:1/",
    };

    internal static TestApi Create(
        Action<IServiceCollection>? services = null, DatabaseProvider provider = DatabaseProvider.Postgres, bool onKestrel = false) =>
        TestApi.LocalDevWith(all =>
        {
            all.RemoveAll<DatabaseChoice>();
            all.AddSingleton(new DatabaseChoice(provider, IsAssumed: false));
            var configuration = all.Last(s => s.ServiceType == typeof(IConfiguration));
            all.AddSingleton<IConfiguration>(sp => new ConfigurationBuilder()
                .AddConfiguration((IConfiguration)(configuration.ImplementationInstance ?? configuration.ImplementationFactory!(sp)))
                .AddInMemoryCollection(Nowhere)
                .Build());
            services?.Invoke(all);
        }, onKestrel);

    internal static async Task UntilAsync(Func<bool> condition)
    {
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(30);
        while (!condition())
        {
            Assert.True(DateTime.UtcNow < deadline, "It did not happen in time.");
            await Task.Delay(5);
        }
    }
}
