using System.Net;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Azure.Core;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// How the stores answer <see cref="IRecipeRepository.HoldsMoreThanAsync"/>: the local file, and the
/// Cosmos DB store reading pages that a fake database serves (the real one: CosmosStorageLimitTests).
/// </summary>
public sealed class RecipeStorageStoreTests : IDisposable
{
    private const string User = "u";
    private static readonly CancellationToken None = CancellationToken.None;
    private static readonly HashSet<string> Nothing = [];

    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-storage-" + Guid.NewGuid().ToString("N"));

    public void Dispose()
    {
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    /// <summary>
    /// A file written before the limit existed, by hand here so that nothing in it comes from this
    /// version: no recipe says how large it is, and all of them count.
    /// </summary>
    [Fact]
    public async Task Recipes_saved_before_the_limit_count_in_the_local_file()
    {
        Directory.CreateDirectory(_directory);
        var path = Path.Combine(_directory, "recipes.json");
        var notes = new string('n', RecipeStorageLimit.MaxBytesPerUser / 2);
        await File.WriteAllTextAsync(path, "[" + string.Join(",", OldRecipe("a", User, notes), OldRecipe("b", User, notes), OldRecipe("c", "other", "")) + "]");
        using var store = new LocalFileRecipeRepository(path);
        var service = new RecipeService(store, new TestSampleRecipes(), new FakeTimeProvider());
        var large = new RecipeInput(Title: "Large", Notes: new string('n', 50_000));

        Assert.Equal(RecipeResultStatus.LimitReached, (await service.CreateAsync(User, large, None)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await service.CreateAsync("other", large, None)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await service.UpdateAsync(User, "a", new RecipeInput(Notes: "Short."), None)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await service.CreateAsync(User, large, None)).Status);
    }

    private static string OldRecipe(string id, string userId, string notes) =>
        $$"""
        {"id":"{{id}}","userId":"{{userId}}","title":"Old","description":"","category":"Dinner","difficulty":"Easy","prepTime":1,
        "cookTime":1,"servings":1,"rating":0,"favorite":false,"tags":[],"ingredients":[],"steps":[],"notes":"{{notes}}",
        "createdAt":"2025-01-01T00:00:00.000Z","updatedAt":"2025-01-01T00:00:00.000Z"}
        """;

    [Fact]
    public async Task The_Cosmos_store_adds_up_every_page_and_leaves_out_the_given_ids()
    {
        var recipes = Enumerable.Range(0, 5).Select(i => InMemoryRecipeRepository.Sample(User, $"r-{i}")).ToList();
        using var database = new PagedCosmosDatabase(recipes, pageSize: 2);
        var store = new CosmosRecipeRepository(database.Container, TimeProvider.System);
        var total = recipes.Sum(RecipeStorageLimit.SizeOf);
        var withoutTwo = recipes.Skip(2).Sum(RecipeStorageLimit.SizeOf);

        Assert.False(await store.HoldsMoreThanAsync(User, total, Nothing, None));
        Assert.True(await store.HoldsMoreThanAsync(User, total - 1, Nothing, None));
        Assert.False(await store.HoldsMoreThanAsync(User, withoutTwo, new HashSet<string> { "r-0", "r-1" }, None));
        Assert.True(await store.HoldsMoreThanAsync(User, withoutTwo - 1, new HashSet<string> { "r-0", "r-1" }, None));
    }

    [Fact]
    public async Task The_Cosmos_store_stops_reading_once_it_knows()
    {
        var recipes = Enumerable.Range(0, 6).Select(i => InMemoryRecipeRepository.Sample(User, $"r-{i}")).ToList();
        using var database = new PagedCosmosDatabase(recipes, pageSize: 2);
        var store = new CosmosRecipeRepository(database.Container, TimeProvider.System);

        Assert.True(await store.HoldsMoreThanAsync(User, 1, Nothing, None));

        Assert.Equal(1, database.PagesServed);
    }

    /// <summary>
    /// Each check holds a page of recipes in memory, and creates have no cap of their own on how many
    /// run at once, so the store sends its checks through <see cref="SizeCheckQueue"/>, on its own clock.
    /// </summary>
    [Fact]
    public async Task The_Cosmos_store_queues_its_size_checks()
    {
        using var database = new PagedCosmosDatabase([InMemoryRecipeRepository.Sample(User, "r-0")], pageSize: 1);
        var clock = new FakeTimeProvider();
        IRecipeRepository store = new CosmosFailureTranslatingRecipeRepository(new CosmosRecipeRepository(database.Container, clock));
        var open = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        database.BeforePage = () => open.Task;

        var running = store.HoldsMoreThanAsync(User, 1, Nothing, None);
        var waiting = store.HoldsMoreThanAsync(User, 1, Nothing, None);
        clock.Advance(SizeCheckQueue.MaxWait);

        await Assert.ThrowsAsync<RecipeStoreException>(() => waiting.WaitAsync(TimeSpan.FromSeconds(30)));
        open.SetResult();
        Assert.True(await running.WaitAsync(TimeSpan.FromSeconds(30)));
    }

    /// <summary>
    /// The method has a default in the interface, so a boundary that forgot it would still compile
    /// and answer, by listing every recipe into memory at once.
    /// </summary>
    [Fact]
    public async Task The_Cosmos_boundary_asks_the_store_itself_and_not_the_interfaces_default()
    {
        var inner = DispatchProxy.Create<IRecipeRepository, CallRecorder>();
        IRecipeRepository boundary = new CosmosFailureTranslatingRecipeRepository(inner);

        Assert.True(await boundary.HoldsMoreThanAsync(User, 1, Nothing, None));

        Assert.Equal([nameof(IRecipeRepository.HoldsMoreThanAsync)], ((CallRecorder)(object)inner).Calls);
    }

    /// <summary>Records the calls; answers true to the one under test and fails any other.</summary>
    public class CallRecorder : DispatchProxy
    {
        public List<string> Calls { get; } = [];

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            Calls.Add(targetMethod!.Name);
            return targetMethod.Name == nameof(IRecipeRepository.HoldsMoreThanAsync)
                ? Task.FromResult(true)
                : throw new NotSupportedException(targetMethod.Name);
        }
    }

    /// <summary>A real SDK container whose queries are answered in this process, page by page, with the given recipes.</summary>
    private sealed class PagedCosmosDatabase : IDisposable
    {
        private readonly HttpClient _http = new(new AccountHandler());
        private readonly CosmosClient _client;
        private readonly PageHandler _pages;

        public PagedCosmosDatabase(IReadOnlyList<Recipe> recipes, int pageSize)
        {
            _pages = new PageHandler(recipes, pageSize);
            var options = CosmosClientOptionsFactory.Create();
            options.ConnectionMode = ConnectionMode.Gateway;
            options.HttpClientFactory = () => _http;
            options.CustomHandlers.Add(_pages);
            _client = new CosmosClient(AccountHandler.Endpoint, new FakeCredential(), options);
            Container = _client.GetContainer("db", "recipes");
        }

        public Container Container { get; }

        public int PagesServed => _pages.Served;

        /// <summary>Runs before each page is served: to count, hold or fail it.</summary>
        public Func<Task>? BeforePage
        {
            set => _pages.BeforePage = value;
        }

        public void Dispose()
        {
            _client.Dispose();
            _http.Dispose();
        }

        private sealed class PageHandler(IReadOnlyList<Recipe> recipes, int pageSize) : RequestHandler
        {
            private int _served;

            public int Served => Volatile.Read(ref _served);

            public Func<Task>? BeforePage { get; set; }

            public override async Task<ResponseMessage> SendAsync(RequestMessage request, CancellationToken cancellationToken)
            {
                if (BeforePage is { } before)
                {
                    await before();
                }

                var start = int.TryParse(request.Headers.ContinuationToken, out var token) ? token : 0;
                var documents = new JsonArray(recipes.Skip(start).Take(pageSize).Select(Document).ToArray());
                var body = new JsonObject { ["_rid"] = "x", ["Documents"] = documents, ["_count"] = documents.Count };
                var response = new ResponseMessage(HttpStatusCode.OK)
                {
                    Content = new MemoryStream(Encoding.UTF8.GetBytes(body.ToJsonString())),
                };
                if (start + pageSize < recipes.Count)
                {
                    response.Headers.Add("x-ms-continuation", (start + pageSize).ToString(System.Globalization.CultureInfo.InvariantCulture));
                }

                Interlocked.Increment(ref _served);
                return response;
            }

            private static JsonNode Document(Recipe recipe)
            {
                var document = JsonSerializer.SerializeToNode(recipe, RecipeJson.Options)!;
                document["_etag"] = "\"1\"";
                return document;
            }
        }

        /// <summary>What the SDK reads about the account and the container before its first query.</summary>
        private sealed class AccountHandler : HttpMessageHandler
        {
            public const string Endpoint = "https://cosmos.invalid/";

            private const string Account = $$"""
                {
                  "id": "fake",
                  "writableLocations": [{ "name": "Local", "databaseAccountEndpoint": "{{Endpoint}}" }],
                  "readableLocations": [{ "name": "Local", "databaseAccountEndpoint": "{{Endpoint}}" }],
                  "userConsistencyPolicy": { "defaultConsistencyLevel": "Session" },
                  "queryEngineConfiguration": "{\"maxSqlQueryInputLength\":262144}"
                }
                """;

            private const string Recipes = """
                {
                  "id": "recipes",
                  "_rid": "1dsSAKnLKAA=",
                  "_self": "dbs/1dsSAA==/colls/1dsSAKnLKAA=/",
                  "partitionKey": { "paths": ["/userId"], "kind": "Hash", "version": 2 }
                }
                """;

            private const string Ranges = """
                {
                  "_rid": "1dsSAKnLKAA=",
                  "PartitionKeyRanges": [{ "id": "0", "_rid": "1dsSAKnLKAACAAAAAAAAUA==", "minInclusive": "", "maxExclusive": "FF" }],
                  "_count": 1
                }
                """;

            protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            {
                var path = request.RequestUri!.AbsolutePath;
                var body = path == "/" ? Account
                    : path.EndsWith("/pkranges", StringComparison.Ordinal) ? Ranges
                    : path == "/dbs/db/colls/recipes" ? Recipes
                    : throw new InvalidOperationException($"Not served by this fake: {request.Method} {request.RequestUri}");

                // The SDK reads the ranges until it is told that nothing changed since the last answer.
                var response = request.Headers.IfNoneMatch.Count > 0
                    ? new HttpResponseMessage(HttpStatusCode.NotModified)
                    : new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
                response.RequestMessage = request;
                response.Headers.TryAddWithoutValidation("ETag", "\"1\"");
                return Task.FromResult(response);
            }
        }

        private sealed class FakeCredential : TokenCredential
        {
            public override AccessToken GetToken(TokenRequestContext requestContext, CancellationToken cancellationToken) =>
                new("not-a-token", DateTimeOffset.UtcNow.AddHours(1));

            public override ValueTask<AccessToken> GetTokenAsync(TokenRequestContext requestContext, CancellationToken cancellationToken) =>
                ValueTask.FromResult(GetToken(requestContext, cancellationToken));
        }
    }
}
