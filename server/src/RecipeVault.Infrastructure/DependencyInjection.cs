using Azure.Core;
using Azure.Identity;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using RecipeVault.Application.Idempotency;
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
                CosmosClientOptionsFactory.Create());
        });

        // The Cosmos stores are wrapped at their boundary: a throttled or unavailable Cosmos DB
        // leaves Infrastructure as the Application's RecipeStoreException, never as an SDK type.
        services.AddSingleton<IRecipeRepository>(sp => RecipesContainer(sp) is { } container
            ? new CosmosFailureTranslatingRecipeRepository(new CosmosRecipeRepository(container, sp.GetRequiredService<TimeProvider>()))
            : new LocalFileRecipeRepository(LocalStorePath(sp, defaultLocalStorePath)));

        // Idempotency-Key records live with the recipes: in the same container (each in its user's
        // partition), or in a sidecar of the same local file.
        services.AddSingleton<IIdempotencyStore>(sp => RecipesContainer(sp) is { } container
            ? new CosmosFailureTranslatingIdempotencyStore(new CosmosIdempotencyStore(container))
            : new LocalFileIdempotencyStore(LocalStorePath(sp, defaultLocalStorePath), sp.GetRequiredService<TimeProvider>()));

        return services;
    }

    /// <summary>The Cosmos DB recipes container when <c>Cosmos:Endpoint</c> is set; null for the local file store.</summary>
    private static Container? RecipesContainer(IServiceProvider sp)
    {
        var cosmos = sp.GetRequiredService<IOptions<CosmosOptions>>().Value;
        return cosmos.IsConfigured
            ? sp.GetRequiredService<CosmosClient>().GetContainer(cosmos.EffectiveDatabaseId, cosmos.EffectiveContainerId)
            : null;
    }

    private static string LocalStorePath(IServiceProvider sp, string defaultLocalStorePath)
    {
        var configuredPath = sp.GetRequiredService<IConfiguration>()["LocalStore:FilePath"];
        return string.IsNullOrWhiteSpace(configuredPath) ? defaultLocalStorePath : configuredPath;
    }
}
