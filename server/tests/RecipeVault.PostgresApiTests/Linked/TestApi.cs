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
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.PostgresApiTests;
using RecipeVault.Tests;

namespace RecipeVault.ApiTests;

/// <summary>
/// What the linked endpoint tests start the API with. It has the members they use of the one in
/// RecipeVault.ApiTests, but every store is the app's own, on a PostgreSQL database of its own:
/// <see cref="Repository"/> and <see cref="IdempotencyStore"/> only put things into that database and look
/// at what is in it. As there, new accounts get no samples unless the test sets them.
/// </summary>
internal sealed class TestApi : IDisposable
{
    private readonly TestDatabase _database = Wait(() => TestDatabase.CreateAsync());
    private readonly WebApplicationFactory<Program> _factory;

    private TestApi(string environment, IEnumerable<(string Key, string? Value)> settings, FakeEntraTenant? tenant)
    {
        var configuration = new Dictionary<string, string?>
        {
            ["Database:Provider"] = "Postgres",
            ["Postgres:ConnectionString"] = _database.App.ConnectionString,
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

        _factory = new WebApplicationFactory<Program>().WithWebHostBuilder(host =>
        {
            host.UseEnvironment(environment);
            host.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(configuration));
            host.ConfigureTestServices(s =>
            {
                s.RemoveAll<ISampleRecipeSource>();
                s.AddSingleton<ISampleRecipeSource>(Samples);
                s.AddLogging(logging => logging.AddFakeLogging());
                if (tenant is not null)
                {
                    s.Configure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, jwt => jwt.BackchannelHttpHandler = tenant);
                }
            });
        });
        Client = _factory.CreateClient();
        Repository = new StoredRecipes(_database, Services.GetRequiredService<IRecipeRepository>());
        IdempotencyStore = new StoredKeyRecords(_database, Services.GetRequiredService<IIdempotencyStore>());
    }

    public StoredRecipes Repository { get; }

    public StoredKeyRecords IdempotencyStore { get; }

    public TestSampleRecipes Samples { get; } = new();

    public HttpClient Client { get; }

    public FakeLogCollector Logs => _factory.Services.GetFakeLogCollector();

    public IServiceProvider Services => _factory.Services;

    public static TestApi LocalDev(params (string Key, string? Value)[] settings) =>
        new(Environments.Development, [("LocalDevAuth:Enabled", "true"), .. settings], null);

    public static TestApi Create(string environment, params (string Key, string? Value)[] settings) => new(environment, settings, null);

    public static TestApi WithEntra(FakeEntraTenant tenant, string environment = "Production", params (string Key, string? Value)[] settings) =>
        new(environment, [("Entra:Authority", FakeEntraTenant.Authority), ("Entra:ClientId", FakeEntraTenant.ClientId), .. settings], tenant);

    public void Dispose()
    {
        Client.Dispose();
        _factory.Dispose();
        Wait(async () =>
        {
            await _database.DisposeAsync();
            return true;
        });
    }

    public IReadOnlyList<FakeLogRecord> ErrorLogs() => Logs.GetSnapshot().Where(r => r.Level >= LogLevel.Error).ToList();

    /// <summary>The linked tests set things up without waiting. On another thread, so that nothing can wait for the test's own.</summary>
    private static T Wait<T>(Func<Task<T>> work) => Task.Run(work).GetAwaiter().GetResult();

    /// <summary>The recipes in the database, through the store the app itself uses.</summary>
    internal sealed class StoredRecipes(TestDatabase database, IRecipeRepository store)
    {
        public IReadOnlyList<Recipe> All => Wait(async () =>
        {
            var recipes = new List<Recipe>();
            foreach (var (user, _) in await database.PairsAsync("SELECT DISTINCT partition, doc_type FROM recipevault.documents WHERE doc_type = 'recipe'"))
            {
                recipes.AddRange((await store.ListVersionedByUserAsync(user, CancellationToken.None)).Recipes());
            }

            return recipes;
        });

        public void Add(Recipe recipe) => Wait(() => store.UpsertAsync(recipe, CancellationToken.None));

        public Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken) =>
            store.GetForUpdateAsync(userId, id, cancellationToken);

        public bool HasSamplesMarker(string userId) => Wait(() => database.ValueAsync<bool>(
            "SELECT EXISTS (SELECT FROM recipevault.documents WHERE partition = $1 AND id = 'samples-marker')", userId));
    }

    /// <summary>The Idempotency-Key records in the database.</summary>
    internal sealed class StoredKeyRecords(TestDatabase database, IIdempotencyStore store)
    {
        public IReadOnlyList<IdempotencyRecord> All => Wait(async () =>
        {
            var records = new List<IdempotencyRecord>();
            foreach (var (user, id) in await database.PairsAsync("SELECT partition, id FROM recipevault.documents WHERE id LIKE 'idem-%'"))
            {
                records.Add((await store.GetAsync(user, id, CancellationToken.None))!.Record);
            }

            return records;
        });

        public void Put(IdempotencyRecord record) => Wait(() => store.TryCreateAsync(record, CancellationToken.None));
    }
}
