using System.Net;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using RecipeVault.Infrastructure;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The whole app, with its own store registrations (TestApi replaces them, so it cannot show
/// this): on App Service without Cosmos DB it refuses to start; locally it starts on the file.
/// </summary>
public sealed class LocalStoreStartupTests : IDisposable
{
    private readonly string _folder = Directory.CreateTempSubdirectory("recipe-vault-startup-").FullName;

    public void Dispose() => Directory.Delete(_folder, recursive: true);

    private WebApplicationFactory<Program> App(string siteName) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(host =>
        {
            host.UseEnvironment("Production");
            host.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["LocalDevAuth:Enabled"] = "false",
                ["Entra:Authority"] = "",
                ["Entra:ClientId"] = "",
                ["Entra:ApiAudience"] = "",
                ["Cosmos:Endpoint"] = "",
                ["LocalStore:FilePath"] = Path.Combine(_folder, "recipes.json"),
                ["WEBSITE_SITE_NAME"] = siteName,
            }));
        });

    [Fact]
    public void On_app_service_without_cosmos_the_app_does_not_start()
    {
        using var factory = App("recipe-vault-api");

        var error = Record.Exception(() => factory.CreateClient());

        Assert.NotNull(error);
        Assert.Contains(Chain(error), e => e is InvalidOperationException && e.Message == DependencyInjection.LocalStoreOnAppServiceMessage);
        Assert.Empty(Directory.EnumerateFileSystemEntries(_folder));
    }

    [Fact]
    public async Task Locally_without_cosmos_the_app_starts_on_the_local_file()
    {
        using var factory = App("");
        using var client = factory.CreateClient();

        var response = await client.GetAsync(new Uri("/api/health", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains("\"storage\":\"local-file\"", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    private static IEnumerable<Exception> Chain(Exception error)
    {
        for (Exception? e = error; e is not null; e = e.InnerException)
        {
            yield return e;
            if (e is AggregateException aggregate)
            {
                foreach (var inner in aggregate.InnerExceptions.SelectMany(Chain))
                {
                    yield return inner;
                }
            }
        }
    }
}
