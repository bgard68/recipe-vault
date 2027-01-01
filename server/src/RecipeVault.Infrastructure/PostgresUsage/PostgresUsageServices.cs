using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;

namespace RecipeVault.Infrastructure.PostgresUsage;

/// <summary>Registers what helps to stay inside the allowance of a hosted PostgreSQL.</summary>
public static class PostgresUsageServices
{
    /// <summary>
    /// Call after <see cref="DependencyInjection.AddInfrastructure"/>. Nothing is made before it is asked for,
    /// and only an app that runs on PostgreSQL may ask: these use the connections of its stores.
    /// </summary>
    public static IServiceCollection AddPostgresUsage(this IServiceCollection services)
    {
        services.AddSingleton(sp => new PostgresShareHashes(
            Source(sp),
            sp.GetRequiredService<TimeProvider>(),
            sp.GetService<ILogger<PostgresShareHashes>>() ?? NullLogger<PostgresShareHashes>.Instance));
        services.AddSingleton(sp => new PostgresDatabaseSize(Source(sp), sp.GetRequiredService<TimeProvider>()));
        return services;
    }

    private static NpgsqlDataSource Source(IServiceProvider services) =>
        services.GetRequiredService<PostgresStoreHost>().Get<NpgsqlDataSource>();
}
