using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.LocalFile;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The store choice in AddInfrastructure: the local JSON file is for development only, and on
/// Azure App Service (WEBSITE_SITE_NAME set) without Cosmos DB configured the app refuses it.
/// </summary>
public sealed class LocalStoreOnAppServiceTests
{
    private static ServiceProvider Build(params (string Key, string? Value)[] settings)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(settings.ToDictionary(s => s.Key, s => s.Value))
            .Build();
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddSingleton(TimeProvider.System);

        // A path in the temp folder that is never written: resolving a local-file store does no I/O.
        services.AddInfrastructure(Path.Combine(Path.GetTempPath(), $"recipe-vault-{Guid.NewGuid():N}.json"));
        return services.BuildServiceProvider();
    }

    [Fact]
    public void On_app_service_without_cosmos_the_recipe_store_is_refused()
    {
        using var provider = Build(("WEBSITE_SITE_NAME", "recipe-vault-api"), ("Cosmos:Endpoint", ""));

        var error = Assert.Throws<InvalidOperationException>(() => provider.GetRequiredService<IRecipeRepository>());

        Assert.Equal(DependencyInjection.LocalStoreOnAppServiceMessage, error.Message);
    }

    [Fact]
    public void On_app_service_without_cosmos_the_idempotency_store_is_refused()
    {
        using var provider = Build(("WEBSITE_SITE_NAME", "recipe-vault-api"));

        var error = Assert.Throws<InvalidOperationException>(() => provider.GetRequiredService<IIdempotencyStore>());

        Assert.Equal(DependencyInjection.LocalStoreOnAppServiceMessage, error.Message);
    }

    [Fact]
    public void An_explicit_local_store_path_does_not_get_round_the_refusal()
    {
        using var provider = Build(
            ("WEBSITE_SITE_NAME", "recipe-vault-api"),
            ("LocalStore:FilePath", Path.Combine(Path.GetTempPath(), "never-written.json")));

        Assert.Throws<InvalidOperationException>(() => provider.GetRequiredService<IRecipeRepository>());
    }

    [Fact]
    public void The_refusal_names_the_settings_but_carries_no_value_from_configuration()
    {
        // Logged as it is at start-up, so it must not echo a setting's value back.
        Assert.DoesNotContain("recipe-vault-api", DependencyInjection.LocalStoreOnAppServiceMessage, StringComparison.Ordinal);
        Assert.Contains("Cosmos:Endpoint", DependencyInjection.LocalStoreOnAppServiceMessage, StringComparison.Ordinal);
        Assert.Contains("WEBSITE_SITE_NAME", DependencyInjection.LocalStoreOnAppServiceMessage, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void Locally_without_cosmos_the_local_file_is_used(string? siteName)
    {
        using var provider = Build(("WEBSITE_SITE_NAME", siteName));

        Assert.IsType<LocalFileRecipeRepository>(provider.GetRequiredService<IRecipeRepository>());
        Assert.IsType<LocalFileIdempotencyStore>(provider.GetRequiredService<IIdempotencyStore>());
    }

    [Fact]
    public void On_app_service_with_cosmos_configured_the_cosmos_stores_are_used()
    {
        // Constructing the client and the stores makes no request, so no emulator is needed.
        using var provider = Build(
            ("WEBSITE_SITE_NAME", "recipe-vault-api"),
            ("Cosmos:Endpoint", "https://localhost:8081/"));

        Assert.IsType<CosmosFailureTranslatingRecipeRepository>(provider.GetRequiredService<IRecipeRepository>());
        Assert.IsType<CosmosFailureTranslatingIdempotencyStore>(provider.GetRequiredService<IIdempotencyStore>());
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData(" ", false)]
    [InlineData("recipe-vault-api", true)]
    public void App_service_is_recognised_by_its_site_name(string? siteName, bool hosted) =>
        Assert.Equal(hosted, AppServiceHost.IsHosted(siteName));
}
