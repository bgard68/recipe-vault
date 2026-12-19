using Azure.Core;
using Azure.Identity;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Infrastructure.Samples;

namespace RecipeVault.Infrastructure;

public static class DependencyInjection
{
    /// <summary>
    /// Registers the recipe store: Cosmos DB when <c>Cosmos:Endpoint</c> is set, otherwise the local
    /// JSON file at <c>LocalStore:FilePath</c> (default <paramref name="defaultLocalStorePath"/>).
    /// The choice is made when the store is first resolved, from the final configuration.
    /// </summary>
    public static IServiceCollection AddInfrastructure(this IServiceCollection services, string defaultLocalStorePath)
    {
        services.AddOptions<CosmosOptions>().BindConfiguration(CosmosOptions.SectionName);

        // The original sample recipes every account starts with, read-only and shared.
        services.TryAddSingleton<ISampleRecipeSource, SampleRecipeCatalog>();

        // Keyless: Entra ID RBAC through managed identity in Azure, the developer's az login locally.
        services.TryAddSingleton<TokenCredential>(_ => new DefaultAzureCredential());

        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<CosmosOptions>>().Value;
            return new CosmosClient(
                options.Endpoint!.Trim(),
                sp.GetRequiredService<TokenCredential>(),
                new CosmosClientOptions
                {
                    ApplicationName = "RecipeVault",
                    UseSystemTextJsonSerializerWithOptions = RecipeJson.Options,
                });
        });

        services.AddSingleton<IRecipeRepository>(sp =>
        {
            var cosmos = sp.GetRequiredService<IOptions<CosmosOptions>>().Value;
            if (cosmos.IsConfigured)
            {
                var container = sp.GetRequiredService<CosmosClient>()
                    .GetContainer(cosmos.EffectiveDatabaseId, cosmos.EffectiveContainerId);
                return new CosmosRecipeRepository(container, sp.GetRequiredService<TimeProvider>());
            }

            var configuredPath = sp.GetRequiredService<IConfiguration>()["LocalStore:FilePath"];
            return new LocalFileRecipeRepository(
                string.IsNullOrWhiteSpace(configuredPath) ? defaultLocalStorePath : configuredPath);
        });

        return services;
    }
}
