using System.Diagnostics;
using System.Net;
using System.Net.Security;
using Microsoft.Azure.Cosmos;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.CosmosTests;

/// <summary>
/// One emulator database per test run: a uniquely named database with a "Recipes" container
/// partitioned by <c>/userId</c>, indexed and with TTL on (<c>defaultTtl: -1</c>) as
/// <c>infra/main.bicep</c> creates it, deleted when
/// the run ends. Tests share it and stay independent by each using their own user ids.
/// <para>
/// A missing key, a bad endpoint or an emulator that does not answer within
/// <see cref="StartupTimeout"/> fails every test in the collection with <see cref="HowToRun"/>.
/// The tests never skip: a skipped test would read as a pass.
/// </para>
/// </summary>
public sealed class CosmosEmulatorFixture : IAsyncLifetime
{
    public const string KeyVariable = "COSMOS_EMULATOR_KEY";

    public const string EndpointVariable = "COSMOS_EMULATOR_ENDPOINT";

    public const string DefaultEndpoint = "https://localhost:8081";

    public const string ContainerId = "Recipes";

    /// <summary>The Linux emulator can take a couple of minutes to accept requests after it starts.</summary>
    private static readonly TimeSpan StartupTimeout = TimeSpan.FromMinutes(3);

    private static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(5);

    private static readonly string HowToRun = string.Join(
        Environment.NewLine,
        "Start the Azure Cosmos DB emulator with a throwaway key of your own and point the tests at it:",
        $"  Set {KeyVariable} to a random key (64 random bytes, base64), for this terminal session only.",
        "  docker run --detach --name cosmos-emulator --publish 8081:8081 --publish 10250-10255:10250-10255 " +
        "--env AZURE_COSMOS_EMULATOR_PARTITION_COUNT=1 --env AZURE_COSMOS_EMULATOR_ENABLE_DATA_PERSISTENCE=false " +
        $"--env AZURE_COSMOS_EMULATOR_KEY=<the same key as {KeyVariable}> " +
        "mcr.microsoft.com/cosmosdb/linux/azure-cosmos-emulator@sha256:9a4f69121f20c1d6502db84625c71ebb441ab61b01880a7b2d3d8031c6dac429",
        $"  Set {EndpointVariable} if the emulator is not at {DefaultEndpoint}.",
        "See docs/setup.md, \"Run the Cosmos DB tests\".");

    private CosmosClient? _client;
    private Database? _database;
    private Uri? _endpoint;
    private string? _key;
    private readonly List<CosmosClient> _extraClients = [];

    public Container Container { get; private set; } = null!;

    public string DatabaseId { get; } = "rv-tests-" + Guid.NewGuid().ToString("N");

    public CosmosRecipeRepository Repository(TimeProvider? clock = null) => new(Container, clock ?? TimeProvider.System);

    public CosmosIdempotencyStore IdempotencyStore() => new(Container);

    /// <summary>
    /// A repository on this run's container through its own client, with <paramref name="handler"/>
    /// first in the request pipeline: for tests that need the store to answer in a way the
    /// emulator cannot be made to on demand, such as a 408. The client is disposed with the fixture.
    /// </summary>
    public CosmosRecipeRepository RepositoryWith(RequestHandler handler)
    {
        ArgumentNullException.ThrowIfNull(handler);
        var options = ClientOptions(_endpoint!.Host);
        options.CustomHandlers.Insert(0, handler);
        var client = new CosmosClient(_endpoint.AbsoluteUri, _key!, options);
        _extraClients.Add(client);
        return new(client.GetContainer(DatabaseId, ContainerId), TimeProvider.System);
    }

    /// <summary>
    /// This run's container through a client of its own, for a test whose requests can leave a
    /// connection broken: the caller disposes the client, so no other test reuses that connection.
    /// The emulator sometimes cuts the connection of an oversized batch mid-upload; on GitHub the
    /// next batch through the same client then failed at once with "response ended prematurely"
    /// or "broken pipe" (11 of 20 runs of the Cosmos DB soak, 2026-12-21).
    /// </summary>
    public (CosmosClient Client, Container Container) OwnClient()
    {
        var client = new CosmosClient(_endpoint!.AbsoluteUri, _key!, ClientOptions(_endpoint.Host));
        return (client, client.GetContainer(DatabaseId, ContainerId));
    }

    public async Task InitializeAsync()
    {
        var key = Environment.GetEnvironmentVariable(KeyVariable);
        if (string.IsNullOrWhiteSpace(key))
        {
            throw new InvalidOperationException($"{KeyVariable} is not set, so the Cosmos DB tests cannot run.{Environment.NewLine}{HowToRun}");
        }

        var endpointText = Environment.GetEnvironmentVariable(EndpointVariable);
        if (string.IsNullOrWhiteSpace(endpointText))
        {
            endpointText = DefaultEndpoint;
        }

        if (!Uri.TryCreate(endpointText.Trim(), UriKind.Absolute, out var endpoint) || endpoint.Scheme != Uri.UriSchemeHttps)
        {
            throw new InvalidOperationException($"{EndpointVariable} must be an absolute https URL, such as {DefaultEndpoint}.{Environment.NewLine}{HowToRun}");
        }

        _endpoint = endpoint;
        _key = key.Trim();
        _client = new CosmosClient(endpoint.AbsoluteUri, _key, ClientOptions(endpoint.Host));
        Container = await ProvisionWhenReadyAsync(_client, endpoint);
    }

    public async Task DisposeAsync()
    {
        try
        {
            if (_database is not null)
            {
                await _database.DeleteAsync();
            }
        }
        finally
        {
            foreach (var client in _extraClients)
            {
                client.Dispose();
            }

            _client?.Dispose();
        }
    }

    private static CosmosClientOptions ClientOptions(string emulatorHost) => new()
    {
        ApplicationName = "RecipeVault.CosmosTests",

        // The emulator's direct-mode ports are not reliably reachable from outside its container;
        // the gateway on 8081 is. LimitToEndpoint stops the SDK from following the emulator's
        // advertised region endpoints (container-internal addresses) instead of the one given.
        ConnectionMode = ConnectionMode.Gateway,
        LimitToEndpoint = true,

        // The same serializer the API registers, so documents round-trip exactly as in production.
        UseSystemTextJsonSerializerWithOptions = RecipeJson.Options,

        CustomHandlers = { new StripSerializationFormatsHandler() },

        HttpClientFactory = () => new HttpClient(new HttpClientHandler
        {
            // The emulator serves a self-signed certificate that no machine trusts. This callback
            // belongs to this test client only (production uses the SDK's default validation) and
            // still requires a valid certificate from any host other than the configured emulator.
            ServerCertificateCustomValidationCallback = (request, _, _, errors) =>
                errors == SslPolicyErrors.None
                || string.Equals(request.RequestUri?.Host, emulatorHost, StringComparison.OrdinalIgnoreCase),
        }),
    };

    /// <summary>
    /// Creates the run's database and container, retrying while the emulator is still starting.
    /// Each attempt is idempotent (create-if-not-exists on this run's unique names).
    /// </summary>
    private async Task<Container> ProvisionWhenReadyAsync(CosmosClient client, Uri endpoint)
    {
        var clock = Stopwatch.StartNew();
        Exception? lastFailure = null;
        while (clock.Elapsed < StartupTimeout)
        {
            using var attempt = new CancellationTokenSource(StartupTimeout - clock.Elapsed);
            try
            {
                _database = (await client.CreateDatabaseIfNotExistsAsync(DatabaseId, cancellationToken: attempt.Token)).Database;
                var response = await _database.CreateContainerIfNotExistsAsync(RecipesContainer(), cancellationToken: attempt.Token);
                await WarmUpAsync(response.Container, attempt.Token);
                return response.Container;
            }
            catch (Exception ex) when (IsEmulatorNotReady(ex))
            {
                // An emulator that is not up yet refuses the connection (HttpRequestException), answers
                // 503 or 408 -- or 403 with substatus 1008, "the account is not available yet" --
                // while its partitions start, or does not answer before this attempt's deadline
                // (cancellation). Those are the waits this loop exists for; anything else, such as
                // 401 for a wrong key or any other 403, is not caught and fails the run at once.
                lastFailure = ex;
            }

            var remaining = StartupTimeout - clock.Elapsed;
            if (remaining > TimeSpan.Zero)
            {
                await Task.Delay(remaining < RetryDelay ? remaining : RetryDelay);
            }
        }

        throw new InvalidOperationException(
            $"The Cosmos DB emulator at {endpoint} did not respond within {StartupTimeout.TotalMinutes:0} minutes." +
            $"{Environment.NewLine}{HowToRun}",
            lastFailure);
    }

    /// <summary>
    /// One write, read and delete in a partition no test uses, before any test runs. A new
    /// container can accept its creation before it is ready for data; the first writes are the
    /// slow ones. Doing them here, inside the startup retry loop, means a cold container costs
    /// startup time instead of failing whichever test happens to run first.
    /// </summary>
    private static async Task WarmUpAsync(Container container, CancellationToken cancellationToken)
    {
        var partition = new PartitionKey("fixture-warm-up");
        var item = new { id = "warm-up", userId = "fixture-warm-up" };
        await container.UpsertItemAsync(item, partition, cancellationToken: cancellationToken);
        using var read = await container.ReadItemStreamAsync(item.id, partition, cancellationToken: cancellationToken);
        read.EnsureSuccessStatusCode();
        await container.DeleteItemAsync<object>(item.id, partition, cancellationToken: cancellationToken);
    }

    /// <summary>The substatus the emulator gives with 403 while it is still starting its account.</summary>
    private const int AccountNotReadySubStatus = 1008;

    private static bool IsEmulatorNotReady(Exception ex) => ex switch
    {
        CosmosException cosmos =>
            cosmos.StatusCode is HttpStatusCode.ServiceUnavailable or HttpStatusCode.RequestTimeout
            || (cosmos.StatusCode == HttpStatusCode.Forbidden && cosmos.SubStatusCode == AccountNotReadySubStatus),
        HttpRequestException => true,
        OperationCanceledException => true,
        _ => false,
    };

    /// <summary>The container as infra/main.bicep defines it: partitioned by /userId, same indexing.</summary>
    private static ContainerProperties RecipesContainer()
    {
        var properties = new ContainerProperties(ContainerId, "/userId")
        {
            // TTL on, nothing expiring by default (-1), as deployed: only documents with their own
            // ttl -- the Idempotency-Key records and pending share lookups -- expire.
            DefaultTimeToLive = -1,
            IndexingPolicy = DeployedIndexingPolicy(),
        };
        return properties;
    }

    /// <summary>
    /// The policy infra/main.bicep deploys, read from the same file
    /// (infra/cosmos-indexing-policy.json), so the emulator runs every query against the real index.
    /// </summary>
    private static IndexingPolicy DeployedIndexingPolicy()
    {
        var file = CosmosIndexingPolicyFile.Load();
        var policy = new IndexingPolicy
        {
            IndexingMode = file.IndexingMode switch
            {
                "consistent" => IndexingMode.Consistent,
                "none" => IndexingMode.None,
                _ => throw new InvalidDataException($"Unknown indexingMode '{file.IndexingMode}' in {CosmosIndexingPolicyFile.FilePath()}."),
            },
            Automatic = file.Automatic,
        };
        foreach (var path in file.IncludedPaths)
        {
            policy.IncludedPaths.Add(new IncludedPath { Path = path });
        }

        foreach (var path in file.ExcludedPaths)
        {
            policy.ExcludedPaths.Add(new ExcludedPath { Path = path });
        }

        return policy;
    }
}

/// <summary>Every Cosmos test class joins this collection, so they share one emulator database.</summary>
[CollectionDefinition(Name)]
public sealed class CosmosEmulatorCollection : ICollectionFixture<CosmosEmulatorFixture>
{
    public const string Name = "Cosmos DB emulator";
}
