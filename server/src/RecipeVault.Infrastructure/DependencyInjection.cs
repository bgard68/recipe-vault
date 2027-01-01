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
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.Postgres.Backup;
using RecipeVault.Infrastructure.Samples;

namespace RecipeVault.Infrastructure;

public static class DependencyInjection
{
    /// <summary>
    /// Registers the stores of the one database that <see cref="DatabaseSelection"/> chooses: Cosmos
    /// DB, PostgreSQL, or the local JSON file at <c>LocalStore:FilePath</c> (default
    /// <paramref name="defaultLocalStorePath"/>) and its sidecars. The choice is made when a store is
    /// first resolved, from the final configuration. On Azure App Service
    /// (<see cref="AppServiceHost"/>) the local file is refused: resolving a store there throws
    /// <see cref="InvalidOperationException"/> with <see cref="LocalStoreOnAppServiceMessage"/>, and
    /// Program resolves every store at start-up so the app fails to start instead of keeping recipes
    /// on the instance's disk.
    /// </summary>
    public static IServiceCollection AddInfrastructure(this IServiceCollection services, string defaultLocalStorePath)
    {
        services.AddOptions<CosmosOptions>().BindConfiguration(CosmosOptions.SectionName);
        services.AddSingleton(sp => DatabaseSelection.Choose(sp.GetRequiredService<IConfiguration>()));
        services.AddSingleton(_ => PostgresThreads.OfThisProcess());
        services.AddSingleton<PostgresStoreHost>();
        AddBackups(services);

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

        string LocalPath(IServiceProvider sp) => LocalStorePath(sp, defaultLocalStorePath);

        // The Cosmos stores are wrapped at their boundary: a throttled or unavailable Cosmos DB
        // leaves Infrastructure as the Application's RecipeStoreException, never as an SDK type.
        AddStore<IRecipeRepository>(
            services,
            (container, clock) => new CosmosFailureTranslatingRecipeRepository(new CosmosRecipeRepository(container, clock), clock),
            sp => new LocalFileRecipeRepository(LocalPath(sp)));

        // Idempotency-Key records live with the recipes: in the same container (each in its user's
        // partition), or in a sidecar of the same local file.
        AddStore<IIdempotencyStore>(
            services,
            (container, clock) => new CosmosFailureTranslatingIdempotencyStore(new CosmosIdempotencyStore(container), clock),
            sp => new LocalFileIdempotencyStore(LocalPath(sp), sp.GetRequiredService<TimeProvider>()));

        // Share records and the lookups from a link's hash: beside the recipes, as the key records are.
        AddStore<IRecipeShareStore>(
            services,
            (container, clock) => new CosmosRecipeShareStore(container, clock),
            sp => new LocalFileRecipeShareStore(LocalPath(sp), sp.GetRequiredService<TimeProvider>()));

        // The users' own pictures: beside the recipes too, and changed together with them.
        AddStore<IRecipePhotoStore>(
            services,
            (container, clock) => new CosmosRecipePhotoStore(container, clock),
            sp => new LocalFileRecipePhotoStore(LocalPath(sp), sp.GetRequiredService<IRecipeRepository>()));

        // The meal plan and the shopping list too: in the same container, or in another sidecar.
        AddStore<IUserDocumentStore>(
            services,
            (container, clock) => new CosmosUserDocumentStore(container, clock),
            sp => new LocalFileUserDocumentStore(LocalPath(sp)));

        // What the site's owner made public: in a partition of its own there, or in another sidecar.
        AddStore<IPublicationStore>(
            services,
            (container, clock) => new CosmosPublicationStore(container, clock),
            sp => new LocalFilePublicationStore(LocalPath(sp)));

        // Which of the owner's recipes stand for the app's own, and which of those are off: beside what is public.
        AddStore<IBuiltInLinkStore>(
            services,
            (container, clock) => new CosmosBuiltInLinkStore(container, clock),
            sp => new LocalFileBuiltInLinkStore(LocalPath(sp)));

        // Deleted recipes, kept for a while: beside the recipes too, and moved together with their pictures.
        AddStore<IDeletedRecipeStore>(
            services,
            (container, clock) => new CosmosDeletedRecipeStore(container, clock),
            sp => new LocalFileDeletedRecipeStore(
                LocalPath(sp),
                sp.GetRequiredService<IRecipeRepository>(),
                sp.GetRequiredService<IRecipePhotoStore>(),
                sp.GetRequiredService<TimeProvider>()));

        AddPagingAndErasure(services);
        return services;
    }

    /// <summary>
    /// The paged list and "delete all my data". Cosmos DB and PostgreSQL have their own (each
    /// translates its own store failures); otherwise the paged list pages over whatever
    /// <see cref="IRecipeRepository"/> is registered, and the erasers are the local-file stores
    /// themselves, so they share those stores' locks. A recipe or key store that cannot erase fails
    /// loudly when first resolved.
    /// </summary>
    private static void AddPagingAndErasure(IServiceCollection services)
    {
        AddStore<IRecipePageReader>(
            services,
            (container, clock) => new CosmosRecipePages(container, clock),
            sp => new OffsetRecipePages(sp.GetRequiredService<IRecipeRepository>()));

        AddStore<IRecipeEraser>(
            services,
            (container, clock) => new CosmosUserDataEraser(container, clock),
            sp => sp.GetRequiredService<IRecipeRepository>() as IRecipeEraser
                ?? throw new InvalidOperationException("The registered recipe store cannot delete all of a user's recipes."));

        AddStore<IIdempotencyEraser>(
            services,
            (container, clock) => new CosmosUserDataEraser(container, clock),
            sp => sp.GetRequiredService<IIdempotencyStore>() as IIdempotencyEraser
                ?? throw new InvalidOperationException("The registered Idempotency-Key store cannot delete all of a user's records."));
    }

    /// <summary>
    /// What the health endpoint needs of the backups. Only with PostgreSQL does the app make its own, but old ones are
    /// deleted at their age with any database, so that a return to Cosmos DB does not keep them for ever.
    /// </summary>
    private static void AddBackups(IServiceCollection services)
    {
        services.AddSingleton(sp => UsesPostgres(sp) ? sp.GetRequiredService<PostgresStoreHost>().Get<BackupStatus>() : BackupStatus.Off());
        services.AddSingleton(sp =>
            UsesPostgres(sp) ? sp.GetRequiredService<PostgresStoreHost>().Get<BackupHousekeeping>() : BackupServices.SweepAlone(sp));

        static bool UsesPostgres(IServiceProvider sp) => sp.GetRequiredService<DatabaseChoice>().Provider == DatabaseProvider.Postgres;
    }

    /// <summary>One store, of whichever database is chosen. Every store goes through here, so no two can disagree.</summary>
    private static void AddStore<TStore>(
        IServiceCollection services,
        Func<Container, TimeProvider, TStore> cosmos,
        Func<IServiceProvider, TStore> localFile)
        where TStore : class =>
        services.AddSingleton(sp => sp.GetRequiredService<DatabaseChoice>().Provider switch
        {
            DatabaseProvider.Cosmos => cosmos(RecipesContainer(sp), sp.GetRequiredService<TimeProvider>()),
            DatabaseProvider.Postgres => sp.GetRequiredService<PostgresStoreHost>().Get<TStore>(),
            DatabaseProvider.LocalFile => localFile(sp),
            var other => throw new InvalidOperationException($"No stores are registered for the database provider {other}."),
        });

    private static Container RecipesContainer(IServiceProvider sp)
    {
        var cosmos = sp.GetRequiredService<IOptions<CosmosOptions>>().Value;
        return sp.GetRequiredService<CosmosClient>().GetContainer(cosmos.EffectiveDatabaseId, cosmos.EffectiveContainerId);
    }

    /// <summary>
    /// A local file on App Service would hold every user's recipes on one instance's disk, out of
    /// reach of backups and lost on a move to another worker, while the app looked healthy. A
    /// fixed text, so it is safe to log: it names the settings, never their values.
    /// </summary>
    public const string LocalStoreOnAppServiceMessage =
        "The app is running on Azure App Service (WEBSITE_SITE_NAME is set), and either Database:Provider is LocalFile " +
        "or neither it nor Cosmos:Endpoint is set. " +
        "The local file store is for development only and is refused on a hosted instance. " +
        "Set Database:Provider to Postgres (with Postgres:ConnectionString) or to Cosmos (with Cosmos:Endpoint, and " +
        "Cosmos:DatabaseId / Cosmos:ContainerId if not the defaults) in the app settings.";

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
