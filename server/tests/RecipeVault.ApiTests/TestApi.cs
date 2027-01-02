using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Testing;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;

namespace RecipeVault.ApiTests;

/// <summary>
/// The whole API in process (the real Program) over an in-memory recipe store. Every setting the
/// tests depend on is given explicitly through an in-memory configuration source, which is added
/// last and so overrides any appsettings file -- including a developer's local
/// appsettings.Development.json. Settings Program reads before the host is built (CORS) go
/// through <see cref="HostSettings"/> instead.
/// </summary>
internal sealed class TestApi : IDisposable
{
    private readonly WebApplicationFactory<Program> _factory;

    private TestApi(
        string environment,
        IReadOnlyDictionary<string, string?> settings,
        IReadOnlyDictionary<string, string>? hostSettings,
        FakeEntraTenant? tenant,
        Action<IServiceCollection>? services,
        StoreSetup store = StoreSetup.InMemory,
        bool onKestrel = false)
    {
        var configuration = new Dictionary<string, string?>
        {
            ["LocalDevAuth:Enabled"] = "false",
            ["Entra:Authority"] = "",
            ["Entra:ClientId"] = "",
            ["Entra:ApiAudience"] = "",
            ["Cosmos:Endpoint"] = "",
            ["WEBSITE_SITE_NAME"] = "",
            ["Sharing:ReportEmail"] = "",
        };
        foreach (var (key, value) in settings)
        {
            configuration[key] = value;
        }

        PhotoStore = new InMemoryRecipePhotoStore(Repository);
        _factory = new WebApplicationFactory<Program>().WithWebHostBuilder(host =>
        {
            host.UseEnvironment(environment);
            foreach (var (key, value) in hostSettings ?? new Dictionary<string, string>())
            {
                host.UseSetting(key, value);
            }

            host.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(configuration));
            host.ConfigureTestServices(s =>
            {
                // The app's own stores only for RealLocalFile, whose LocalStore:FilePath the
                // caller points at a temporary folder; otherwise never the local-file store or its
                // sidecar: that would write next to the developer's data.
                if (store != StoreSetup.RealLocalFile)
                {
                    s.RemoveAll<IRecipeRepository>();
                    s.AddSingleton<IRecipeRepository>(store == StoreSetup.InMemoryBehindCosmosBoundary
                        ? new CosmosFailureTranslatingRecipeRepository(Repository)
                        : Repository);
                    s.RemoveAll<IIdempotencyStore>();
                    s.AddSingleton<IIdempotencyStore>(IdempotencyStore);

                    // "Delete all my data" over the same fakes (the app's own registration needs
                    // a store that erases, which the Cosmos boundary wrapper is not).
                    s.RemoveAll<IRecipeEraser>();
                    s.AddSingleton<IRecipeEraser>(Repository);
                    s.RemoveAll<IIdempotencyEraser>();
                    s.AddSingleton<IIdempotencyEraser>(IdempotencyStore);
                    s.RemoveAll<IRecipeShareStore>();
                    s.AddSingleton<IRecipeShareStore>(ShareStore);

                    // The meal plan and the shopping list.
                    s.RemoveAll<IUserDocumentStore>();
                    s.AddSingleton<IUserDocumentStore>(Documents);

                    // The users' own pictures.
                    s.RemoveAll<IRecipePhotoStore>();
                    s.AddSingleton<IRecipePhotoStore>(PhotoStore);

                    // What the site's owner made public.
                    s.RemoveAll<IPublicationStore>();
                    s.AddSingleton<IPublicationStore>(PublicationStore);
                    s.RemoveAll<IBuiltInLinkStore>();
                    s.AddSingleton<IBuiltInLinkStore>(LinkStore);

                    // The deleted recipes that are kept, over whichever recipe and picture store is
                    // registered in the end: a test may replace those.
                    s.RemoveAll<IDeletedRecipeStore>();
                    s.AddSingleton<IDeletedRecipeStore>(sp => new InMemoryDeletedRecipeStore(
                        sp.GetRequiredService<IRecipeRepository>(), sp.GetRequiredService<IRecipePhotoStore>()));
                }

                // No samples unless a test asks for them, so the list holds only what a test adds.
                s.RemoveAll<ISampleRecipeSource>();
                s.AddSingleton<ISampleRecipeSource>(Samples);
                s.AddLogging(logging => logging.AddFakeLogging());
                if (tenant is not null)
                {
                    s.Configure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, jwt => jwt.BackchannelHttpHandler = tenant);
                }

                services?.Invoke(s);
            });
        });
        if (onKestrel)
        {
            _factory.UseKestrelOnFreePort();
        }

        Client = _factory.CreateClient();
    }

    public InMemoryRecipeRepository Repository { get; } = new();

    public InMemoryIdempotencyStore IdempotencyStore { get; } = new();

    public InMemoryRecipeShareStore ShareStore { get; } = new();

    public InMemoryUserDocumentStore Documents { get; } = new();

    public InMemoryRecipePhotoStore PhotoStore { get; }

    public InMemoryPublicationStore PublicationStore { get; } = new();

    /// <summary>Which of the owner's recipes stand for the app's own.</summary>
    public InMemoryBuiltInLinkStore LinkStore { get; } = new();

    public InMemoryDeletedRecipeStore DeletedStore => (InMemoryDeletedRecipeStore)Services.GetRequiredService<IDeletedRecipeStore>();

    /// <summary>The samples new accounts get; empty unless a test sets them.</summary>
    public TestSampleRecipes Samples { get; } = new();

    public HttpClient Client { get; }

    public FakeLogCollector Logs => _factory.Services.GetFakeLogCollector();

    public IServiceProvider Services => _factory.Services;

    /// <summary>Development with the sign-in bypass on: every request is the local dev user.</summary>
    public static TestApi LocalDev(params (string Key, string? Value)[] settings) =>
        Create(Environments.Development, [("LocalDevAuth:Enabled", "true"), .. settings]);

    /// <summary>
    /// As <see cref="LocalDev"/>, with the in-memory store behind the Cosmos DB store's boundary
    /// (<see cref="CosmosFailureTranslatingRecipeRepository"/>), as the app wraps the real Cosmos
    /// store: a Cosmos exception set on <see cref="Repository"/> reaches the HTTP layer the way a
    /// real Cosmos failure does.
    /// </summary>
    public static TestApi LocalDevBehindCosmosBoundary() =>
        new(
            Environments.Development,
            new Dictionary<string, string?> { ["LocalDevAuth:Enabled"] = "true" },
            null,
            null,
            null,
            StoreSetup.InMemoryBehindCosmosBoundary);

    /// <summary>
    /// As <see cref="LocalDev"/>, over the app's real local-file stores (recipes and
    /// Idempotency-Key sidecar) at <paramref name="dataFile"/>, which the caller owns and deletes.
    /// <see cref="Repository"/> and <see cref="IdempotencyStore"/> are not used.
    /// </summary>
    public static TestApi LocalDevOverLocalFile(string dataFile) =>
        new(
            Environments.Development,
            new Dictionary<string, string?> { ["LocalDevAuth:Enabled"] = "true", ["LocalStore:FilePath"] = dataFile },
            null,
            null,
            null,
            StoreSetup.RealLocalFile);

    /// <summary>
    /// As <see cref="LocalDev"/>, with <paramref name="services"/> applied after the test doubles;
    /// <paramref name="onKestrel"/>: on the real server and a port of its own, not in memory.
    /// </summary>
    public static TestApi LocalDevWith(Action<IServiceCollection> services, bool onKestrel = false) =>
        new(
            Environments.Development,
            new Dictionary<string, string?> { ["LocalDevAuth:Enabled"] = "true" },
            null,
            null,
            services,
            onKestrel: onKestrel);

    public static TestApi Create(string environment, params (string Key, string? Value)[] settings) =>
        new(environment, settings.ToDictionary(s => s.Key, s => s.Value), null, null, null);

    public static TestApi WithEntra(FakeEntraTenant tenant, string environment = "Production", params (string Key, string? Value)[] settings) =>
        new(
            environment,
            new[] { ("Entra:Authority", (string?)FakeEntraTenant.Authority), ("Entra:ClientId", FakeEntraTenant.ClientId) }
                .Concat(settings)
                .ToDictionary(s => s.Item1, s => s.Item2),
            null,
            tenant,
            null);

    /// <summary>As <see cref="WithEntra"/> in Production, with a clock of its own. Sign-in tokens keep the real time.</summary>
    public static TestApi WithEntraAt(TimeProvider clock, FakeEntraTenant tenant, params (string Key, string? Value)[] settings) =>
        new(
            Environments.Production,
            new[] { ("Entra:Authority", (string?)FakeEntraTenant.Authority), ("Entra:ClientId", FakeEntraTenant.ClientId) }
                .Concat(settings)
                .ToDictionary(s => s.Item1, s => s.Item2),
            null,
            tenant,
            services =>
            {
                services.RemoveAll<TimeProvider>();
                services.AddSingleton(clock);
            });

    public static TestApi HostSettings(string environment, params (string Key, string Value)[] hostSettings) =>
        new(environment, new Dictionary<string, string?>(), hostSettings.ToDictionary(s => s.Key, s => s.Value), null, null);

    public void Dispose()
    {
        Client.Dispose();
        _factory.Dispose();
    }

    public IReadOnlyList<FakeLogRecord> ErrorLogs() =>
        Logs.GetSnapshot().Where(r => r.Level >= LogLevel.Error).ToList();

    /// <summary>Which recipe and Idempotency-Key stores the API runs over.</summary>
    private enum StoreSetup
    {
        /// <summary><see cref="Repository"/> and <see cref="IdempotencyStore"/>.</summary>
        InMemory,

        /// <summary>As <see cref="InMemory"/>, with the recipe store behind the Cosmos DB boundary.</summary>
        InMemoryBehindCosmosBoundary,

        /// <summary>The app's own registrations: the local-file stores at <c>LocalStore:FilePath</c>.</summary>
        RealLocalFile,
    }
}
