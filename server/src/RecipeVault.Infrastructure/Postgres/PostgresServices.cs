using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>Registers the PostgreSQL stores. They need a <see cref="TimeProvider"/>, as the Cosmos DB ones do.</summary>
internal static class PostgresServices
{
    /// <summary>
    /// Nothing connects here. Settings that cannot be used throw when the first store is resolved
    /// (<see cref="PostgresConnections.Create"/>), which the app does at start-up.
    /// </summary>
    internal static IServiceCollection AddPostgresStores(this IServiceCollection services, PostgresOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        services.AddSingleton(_ => PostgresConnections.Create(options));
        services.AddSingleton<PostgresPurge>();
        services.AddSingleton(sp => new PostgresDailyPurge(
            sp.GetRequiredService<PostgresPurge>(),
            sp.GetRequiredService<TimeProvider>(),
            sp.GetService<ILogger<PostgresDailyPurge>>() ?? NullLogger<PostgresDailyPurge>.Instance));
        services.AddSingleton<PostgresDatabase>();

        services.AddSingleton<IRecipeRepository, PostgresRecipeRepository>();
        services.AddSingleton<IRecipePageReader, PostgresRecipePages>();
        services.AddSingleton<IRecipeEraser, PostgresRecipeEraser>();
        services.AddSingleton<IRecipePhotoStore, PostgresRecipePhotoStore>();
        services.AddSingleton<IUserDocumentStore, PostgresUserDocumentStore>();
        services.AddSingleton<IDeletedRecipeStore, PostgresDeletedRecipeStore>();
        services.AddSingleton<IRecipeShareStore, PostgresRecipeShareStore>();
        services.AddSingleton<IPublicationStore, PostgresPublicationStore>();
        services.AddSingleton<IBuiltInLinkStore, PostgresBuiltInLinkStore>();
        services.AddSingleton<IIdempotencyStore, PostgresIdempotencyStore>();
        services.AddSingleton<IIdempotencyEraser, PostgresIdempotencyStore>();
        return services;
    }
}
