using Azure.Core;
using Azure.Identity;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Infrastructure.Samples;

namespace RecipeVault.Infrastructure;

public static class DependencyInjection
{
    /// <summary>
    /// Registers the stores: Cosmos DB when <c>Cosmos:Endpoint</c> is set, otherwise the local JSON
    /// file at <c>LocalStore:FilePath</c> (default <paramref name="defaultLocalStorePath"/>) and its
    /// sidecars. The choice is made when a store is first resolved, from the final configuration.
    /// On Azure App Service (<see cref="AppServiceHost"/>) the local file is refused: resolving a
    /// store there without <c>Cosmos:Endpoint</c> throws <see cref="InvalidOperationException"/>
    /// with <see cref="LocalStoreOnAppServiceMessage"/>, and Program resolves every store at start-up
    /// so the app fails to start instead of keeping recipes on the instance's disk.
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
            ? new CosmosFailureTranslatingRecipeRepository(
                new CosmosRecipeRepository(container, sp.GetRequiredService<TimeProvider>()), sp.GetRequiredService<TimeProvider>())
            : new LocalFileRecipeRepository(LocalStorePath(sp, defaultLocalStorePath)));

        // Idempotency-Key records live with the recipes: in the same container (each in its user's
        // partition), or in a sidecar of the same local file.
        services.AddSingleton<IIdempotencyStore>(sp => RecipesContainer(sp) is { } container
            ? new CosmosFailureTranslatingIdempotencyStore(new CosmosIdempotencyStore(container), sp.GetRequiredService<TimeProvider>())
            : new LocalFileIdempotencyStore(LocalStorePath(sp, defaultLocalStorePath), sp.GetRequiredService<TimeProvider>()));

        // Share records and the lookups from a link's hash: beside the recipes, as the key records are.
        services.AddSingleton<IRecipeShareStore>(sp => RecipesContainer(sp) is { } container
            ? new CosmosRecipeShareStore(container, sp.GetRequiredService<TimeProvider>())
            : new LocalFileRecipeShareStore(LocalStorePath(sp, defaultLocalStorePath), sp.GetRequiredService<TimeProvider>()));

        // The users' own pictures: beside the recipes too, and changed together with them.
        services.AddSingleton<IRecipePhotoStore>(sp => RecipesContainer(sp) is { } container
            ? new CosmosRecipePhotoStore(container, sp.GetRequiredService<TimeProvider>())
            : new LocalFileRecipePhotoStore(LocalStorePath(sp, defaultLocalStorePath), sp.GetRequiredService<IRecipeRepository>()));

        // The meal plan and the shopping list too: in the same container, or in another sidecar.
        services.AddSingleton<IUserDocumentStore>(sp => RecipesContainer(sp) is { } container
            ? new CosmosUserDocumentStore(container, sp.GetRequiredService<TimeProvider>())
            : new LocalFileUserDocumentStore(LocalStorePath(sp, defaultLocalStorePath)));

        // What the site's owner made public: in a partition of its own there, or in another sidecar.
        services.AddSingleton<IPublicationStore>(sp => RecipesContainer(sp) is { } container
            ? new CosmosPublicationStore(container, sp.GetRequiredService<TimeProvider>())
            : new LocalFilePublicationStore(LocalStorePath(sp, defaultLocalStorePath)));

        // Which of the owner's recipes stand for the app's own, and which of those are off: beside what is public.
        services.AddSingleton<IBuiltInLinkStore>(sp => RecipesContainer(sp) is { } container
            ? new CosmosBuiltInLinkStore(container, sp.GetRequiredService<TimeProvider>())
            : new LocalFileBuiltInLinkStore(LocalStorePath(sp, defaultLocalStorePath)));

        // Deleted recipes, kept for a while: beside the recipes too, and moved together with their pictures.
        services.AddSingleton<IDeletedRecipeStore>(sp => RecipesContainer(sp) is { } container
            ? new CosmosDeletedRecipeStore(container, sp.GetRequiredService<TimeProvider>())
            : new LocalFileDeletedRecipeStore(
                LocalStorePath(sp, defaultLocalStorePath),
                sp.GetRequiredService<IRecipeRepository>(),
                sp.GetRequiredService<IRecipePhotoStore>(),
                sp.GetRequiredService<TimeProvider>()));

        AddPagingAndErasure(services);
        return services;
    }

    /// <summary>
    /// The paged list and "delete all my data". Cosmos DB has its own (each translates its own
    /// store failures); otherwise the paged list pages over whatever <see cref="IRecipeRepository"/>
    /// is registered, and the erasers are the local-file stores themselves, so they share those
    /// stores' locks. A recipe or key store that cannot erase fails loudly when first resolved.
    /// </summary>
    private static void AddPagingAndErasure(IServiceCollection services)
    {
        services.AddSingleton<IRecipePageReader>(sp => RecipesContainer(sp) is { } container
            ? new CosmosRecipePages(container, sp.GetRequiredService<TimeProvider>())
            : new OffsetRecipePages(sp.GetRequiredService<IRecipeRepository>()));

        services.AddSingleton<IRecipeEraser>(sp => RecipesContainer(sp) is { } container
            ? new CosmosUserDataEraser(container, sp.GetRequiredService<TimeProvider>())
            : sp.GetRequiredService<IRecipeRepository>() as IRecipeEraser
                ?? throw new InvalidOperationException("The registered recipe store cannot delete all of a user's recipes."));

        services.AddSingleton<IIdempotencyEraser>(sp => RecipesContainer(sp) is { } container
            ? new CosmosUserDataEraser(container, sp.GetRequiredService<TimeProvider>())
            : sp.GetRequiredService<IIdempotencyStore>() as IIdempotencyEraser
                ?? throw new InvalidOperationException("The registered Idempotency-Key store cannot delete all of a user's records."));
    }

    /// <summary>The Cosmos DB recipes container when <c>Cosmos:Endpoint</c> is set; null for the local file store.</summary>
    private static Container? RecipesContainer(IServiceProvider sp)
    {
        var cosmos = sp.GetRequiredService<IOptions<CosmosOptions>>().Value;
        return cosmos.IsConfigured
            ? sp.GetRequiredService<CosmosClient>().GetContainer(cosmos.EffectiveDatabaseId, cosmos.EffectiveContainerId)
            : null;
    }

    /// <summary>
    /// A local file on App Service would hold every user's recipes on one instance's disk, out of
    /// reach of backups and lost on a move to another worker, while the app looked healthy. A
    /// fixed text, so it is safe to log: it names the settings, never their values.
    /// </summary>
    public const string LocalStoreOnAppServiceMessage =
        "Cosmos:Endpoint is not set, and the app is running on Azure App Service (WEBSITE_SITE_NAME is set). " +
        "The local file store is for development only and is refused on a hosted instance. " +
        "Set Cosmos:Endpoint (and Cosmos:DatabaseId / Cosmos:ContainerId if not the defaults) in the app settings.";

    private static string LocalStorePath(IServiceProvider sp, string defaultLocalStorePath)
    {
        var configuration = sp.GetRequiredService<IConfiguration>();
        if (AppServiceHost.IsHosted(configuration))
        {
            throw new InvalidOperationException(LocalStoreOnAppServiceMessage);
        }

        var configuredPath = configuration["LocalStore:FilePath"];
        return string.IsNullOrWhiteSpace(configuredPath) ? defaultLocalStorePath : configuredPath;
    }
}
