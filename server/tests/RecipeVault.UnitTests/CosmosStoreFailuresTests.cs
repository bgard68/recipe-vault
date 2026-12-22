using System.Net;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using Xunit;

namespace RecipeVault.Tests;

/// <summary>
/// The Cosmos DB stores' boundary: a throttled (429), unavailable (503) or timed-out (408) Cosmos DB
/// leaves Infrastructure as the Application's <see cref="RecipeStoreException"/>, with the retry
/// hint, the activity id and the original exception kept; every other failure, cancellation and
/// every result passes through untouched; and the app registers the Cosmos stores behind it.
/// </summary>
public sealed class CosmosStoreFailuresTests
{
    private static readonly CancellationToken None = CancellationToken.None;

    private sealed class FakeCosmosException(HttpStatusCode status, TimeSpan? retryAfter)
        : CosmosException("Request failed. secret detail from a document", status, 0, "activity-1", 1.0)
    {
        public override TimeSpan? RetryAfter { get; } = retryAfter;
    }

    public static TheoryData<Exception, RecipeStoreFailureKind, TimeSpan?, string> Translated => new()
    {
        { new FakeCosmosException(HttpStatusCode.TooManyRequests, TimeSpan.FromMilliseconds(1200)), RecipeStoreFailureKind.Throttled, TimeSpan.FromMilliseconds(1200), "activity-1" },
        { new FakeCosmosException(HttpStatusCode.ServiceUnavailable, null), RecipeStoreFailureKind.Unavailable, null, "activity-1" },
        { new FakeCosmosException(HttpStatusCode.RequestTimeout, null), RecipeStoreFailureKind.Unavailable, null, "activity-1" },
        { new CosmosBatchException(HttpStatusCode.TooManyRequests, TimeSpan.FromSeconds(4), "activity-2", "x"), RecipeStoreFailureKind.Throttled, TimeSpan.FromSeconds(4), "activity-2" },
        { new CosmosBatchException(HttpStatusCode.ServiceUnavailable, null, "activity-3", "x"), RecipeStoreFailureKind.Unavailable, null, "activity-3" },
        { new CosmosBatchException(HttpStatusCode.RequestTimeout, null, "activity-4", "x"), RecipeStoreFailureKind.Unavailable, null, "activity-4" },
    };

    [Theory]
    [MemberData(nameof(Translated))]
    public void A_throttled_unavailable_or_timed_out_store_is_translated_with_its_hint_and_activity(
        Exception thrown, RecipeStoreFailureKind kind, TimeSpan? retryAfter, string activityId)
    {
        var translated = CosmosStoreFailures.Translate(thrown);

        Assert.NotNull(translated);
        Assert.Equal(kind, translated.Kind);
        Assert.Equal(retryAfter, translated.RetryAfter);
        Assert.Equal(activityId, translated.ActivityId);
        Assert.Same(thrown, translated.InnerException);
        Assert.DoesNotContain("secret", translated.Message);
    }

    [Theory]
    [InlineData(HttpStatusCode.NotFound)]
    [InlineData(HttpStatusCode.Conflict)]
    [InlineData(HttpStatusCode.Forbidden)]
    [InlineData(HttpStatusCode.RequestEntityTooLarge)]
    [InlineData(HttpStatusCode.InternalServerError)]
    public void Any_other_status_is_not_translated(HttpStatusCode status)
    {
        Assert.Null(CosmosStoreFailures.Translate(new FakeCosmosException(status, null)));
        Assert.Null(CosmosStoreFailures.Translate(new CosmosBatchException(status, null, null, "x")));
    }

    [Fact]
    public void Exceptions_that_are_not_Cosmos_failures_are_not_translated()
    {
        Assert.Null(CosmosStoreFailures.Translate(null));
        Assert.Null(CosmosStoreFailures.Translate(new InvalidOperationException("boom")));
        Assert.Null(CosmosStoreFailures.Translate(new OperationCanceledException()));
        Assert.Null(CosmosStoreFailures.Translate(new RecipeBatchTooLargeException(3, 2)));
    }

    [Fact]
    public async Task The_repository_boundary_rethrows_a_throttled_store_as_a_RecipeStoreException()
    {
        var thrown = new FakeCosmosException(HttpStatusCode.TooManyRequests, TimeSpan.FromSeconds(2));
        var boundary = new CosmosFailureTranslatingRecipeRepository(new InMemoryRecipeRepository { FailWith = thrown });

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => boundary.ListVersionedByUserAsync("u", None));

        Assert.Equal(RecipeStoreFailureKind.Throttled, error.Kind);
        Assert.Same(thrown, error.InnerException);
    }

    public static TheoryData<Exception> PassedThrough => new()
    {
        new FakeCosmosException(HttpStatusCode.InternalServerError, null),
        new InvalidOperationException("boom"),
        new OperationCanceledException("cancelled"),
        new RecipeBatchTooLargeException(3, 2),
    };

    [Theory]
    [MemberData(nameof(PassedThrough))]
    public async Task The_repository_boundary_lets_every_other_exception_through_as_it_is(Exception thrown)
    {
        var boundary = new CosmosFailureTranslatingRecipeRepository(new InMemoryRecipeRepository { FailWith = thrown });

        var error = await Assert.ThrowsAnyAsync<Exception>(() => boundary.CountByUserAsync("u", None));

        Assert.Same(thrown, error);
    }

    [Fact]
    public async Task The_repository_boundary_passes_results_through()
    {
        var inner = new InMemoryRecipeRepository(StorageBackends.Cosmos);
        var boundary = new CosmosFailureTranslatingRecipeRepository(inner);

        var saved = await boundary.UpsertAsync(InMemoryRecipeRepository.Sample("u", "r-1"), None);

        Assert.Equal(StorageBackends.Cosmos, boundary.Backend);
        Assert.Equal(saved, await boundary.GetForUpdateAsync("u", "r-1", None));
        Assert.Equal(1, await boundary.CountByUserAsync("u", None));
    }

    [Fact]
    public async Task The_idempotency_store_boundary_translates_too()
    {
        var thrown = new FakeCosmosException(HttpStatusCode.ServiceUnavailable, null);
        var boundary = new CosmosFailureTranslatingIdempotencyStore(new FailingIdempotencyStore(thrown));

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => boundary.ReleaseAsync("u", "idem-x", "\"v\"", None));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.Same(thrown, error.InnerException);
        await Assert.ThrowsAsync<RecipeStoreException>(() => boundary.GetAsync("u", "idem-x", None));
    }

    /// <summary>With Cosmos DB configured, both stores the app resolves are behind the boundary.</summary>
    [Fact]
    public void The_app_registers_the_Cosmos_stores_behind_the_boundary()
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Cosmos:Endpoint"] = "https://localhost:8081" })
            .Build();
        using var services = new ServiceCollection()
            .AddSingleton<IConfiguration>(configuration)
            .AddSingleton(TimeProvider.System)
            .AddInfrastructure(Path.Combine(Path.GetTempPath(), "rv-unused-" + Guid.NewGuid().ToString("N"), "recipes.json"))
            .BuildServiceProvider();

        var repository = services.GetRequiredService<IRecipeRepository>();
        Assert.IsType<CosmosFailureTranslatingRecipeRepository>(repository);
        Assert.Equal(StorageBackends.Cosmos, repository.Backend);
        Assert.IsType<CosmosFailureTranslatingIdempotencyStore>(services.GetRequiredService<IIdempotencyStore>());
    }

    /// <summary>
    /// The paged list and both erasers have Cosmos implementations of their own. Were one left on
    /// the local store's path, the page would still answer (over the whole list) and the erasers
    /// would fail only when first used. Resolving makes no request, so no emulator is needed.
    /// </summary>
    [Fact]
    public void The_app_registers_the_Cosmos_paging_and_erasers()
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Cosmos:Endpoint"] = "https://localhost:8081" })
            .Build();
        using var services = new ServiceCollection()
            .AddSingleton<IConfiguration>(configuration)
            .AddSingleton(TimeProvider.System)
            .AddInfrastructure(Path.Combine(Path.GetTempPath(), "rv-unused-" + Guid.NewGuid().ToString("N"), "recipes.json"))
            .BuildServiceProvider();

        Assert.IsType<CosmosRecipePages>(services.GetRequiredService<IRecipePageReader>());
        Assert.IsType<CosmosUserDataEraser>(services.GetRequiredService<IRecipeEraser>());
        Assert.IsType<CosmosUserDataEraser>(services.GetRequiredService<IIdempotencyEraser>());
    }

    private sealed class FailingIdempotencyStore(Exception failure) : IIdempotencyStore
    {
        public Task<string?> TryCreateAsync(IdempotencyRecord record, CancellationToken cancellationToken) => throw failure;

        public Task<VersionedIdempotencyRecord?> GetAsync(string userId, string id, CancellationToken cancellationToken) => throw failure;

        public Task<string?> TryReplaceAsync(IdempotencyRecord record, string version, CancellationToken cancellationToken) => throw failure;

        public Task ReleaseAsync(string userId, string id, string version, CancellationToken cancellationToken) => throw failure;
    }
}
