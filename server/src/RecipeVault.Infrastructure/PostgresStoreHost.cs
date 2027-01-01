using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.Postgres.Backup;

namespace RecipeVault.Infrastructure;

/// <summary>
/// The PostgreSQL stores, in a container of their own that is built when the first one is asked for.
/// <c>AddPostgresStores</c> registers the same ports as the other databases and needs the connection
/// at once, while the database is chosen only when a store is resolved, from the final configuration.
/// The app's own container creates this and disposes it, and with it the connection pool.
/// </summary>
internal sealed class PostgresStoreHost : IDisposable, IAsyncDisposable
{
    private readonly ServiceProvider _stores;

    public PostgresStoreHost(IServiceProvider app)
    {
        var options = app.GetRequiredService<IConfiguration>().GetSection(PostgresOptions.SectionName).Get<PostgresOptions>()
            ?? throw new InvalidOperationException(DatabaseSelection.MissingConnectionStringMessage);

        // What the stores share with the rest of the app. Instances, so this container does not dispose them.
        var services = new ServiceCollection();
        services.AddSingleton(app.GetRequiredService<TimeProvider>());
        services.AddSingleton(app.GetService<ILoggerFactory>() ?? NullLoggerFactory.Instance);
        services.AddSingleton(typeof(ILogger<>), typeof(Logger<>));
        services.AddPostgresStores(options);
        services.AddPostgresBackup(app.GetRequiredService<IConfiguration>());
        _stores = services.BuildServiceProvider();

        // Here, because this is built only when PostgreSQL is chosen, and no store can be had before it.
        app.GetRequiredService<PostgresThreads>().Reserve(_stores.GetRequiredService<ILogger<PostgresThreads>>());
    }

    public TStore Get<TStore>()
        where TStore : class => _stores.GetRequiredService<TStore>();

    public void Dispose() => _stores.Dispose();

    public ValueTask DisposeAsync() => _stores.DisposeAsync();
}
