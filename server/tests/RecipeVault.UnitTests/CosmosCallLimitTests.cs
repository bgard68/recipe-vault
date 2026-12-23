using Azure.Identity;
using Microsoft.Azure.Cosmos;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// A Cosmos DB that does not answer is reported as unavailable after <see cref="CosmosCallLimit"/>,
/// by every store, on a clock the test moves; work made of many answered calls is not cut off; and
/// the faults that come before the database is asked are reported as unavailable too.
/// </summary>
public sealed class CosmosCallLimitTests
{
    private static readonly CancellationToken None = CancellationToken.None;
    private static readonly TimeSpan Soon = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan Slow = CosmosCallLimit.MaxTime * 0.75;
    private static readonly Recipe Soup = InMemoryRecipeRepository.Sample("u", "r-0");
    private static readonly RecipeShare Share = new("u", "r-0", new string('0', 64), "2026-01-02T03:04:05.000Z");
    private static readonly ShareLookup Lookup = new(Share.TokenHash, "u", "r-0");
    private static readonly IdempotencyRecord Key = new("idem-x", "u", "create", "h", IdempotencyRecord.Pending, default, default);

    private readonly FakeTimeProvider _clock = new();

    private static async Task AssertUnavailable(Task call)
    {
        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => call.WaitAsync(Soon));
        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.IsType<TimeoutException>(error.InnerException);
    }

    [Fact]
    public async Task A_call_is_given_up_on_at_the_limit_and_not_before()
    {
        CancellationToken given = default;
        var never = new TaskCompletionSource<int>();
        var call = CosmosCallLimit.RunAsync(token => { given = token; return never.Task; }, _clock, None);

        _clock.Advance(CosmosCallLimit.MaxTime - TimeSpan.FromMilliseconds(1));
        Assert.False(given.IsCancellationRequested);
        Assert.False(call.IsCompleted);

        _clock.Advance(TimeSpan.FromMilliseconds(1));
        await AssertUnavailable(call);
        Assert.True(given.IsCancellationRequested);
    }

    /// <summary>The web app's 30 seconds are API_ATTEMPT_TIMEOUT_MS in src/api/retryPolicy.ts.</summary>
    [Fact]
    public void The_limit_leaves_the_web_app_time_to_hear_of_it() =>
        Assert.InRange(CosmosCallLimit.MaxTime, TimeSpan.FromSeconds(15), TimeSpan.FromSeconds(25));

    [Fact]
    public async Task The_callers_own_cancellation_stays_a_cancellation()
    {
        using var caller = new CancellationTokenSource();
        var call = CosmosStoreFailures.GuardAsync(
            async token => { await Task.Delay(Timeout.InfiniteTimeSpan, token); return 0; }, _clock, caller.Token);

        await caller.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => call.WaitAsync(Soon));
    }

    [Fact]
    public async Task It_stays_a_cancellation_when_the_store_notices_nothing_until_the_limit()
    {
        using var caller = new CancellationTokenSource();
        var call = CosmosStoreFailures.GuardAsync(_ => new TaskCompletionSource<int>().Task, _clock, caller.Token);

        await caller.CancelAsync();
        _clock.Advance(CosmosCallLimit.MaxTime);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => call.WaitAsync(Soon));
    }

    private static readonly Dictionary<string, Func<IRecipeRepository, Task>> RecipeCalls = new()
    {
        ["count"] = s => s.CountByUserAsync("u", None),
        ["read"] = s => s.GetForUpdateAsync("u", "r-0", None),
        ["upsert"] = s => s.UpsertAsync(Soup, None),
        ["replace"] = s => s.ReplaceAsync(Soup, "\"1\"", None),
        ["import"] = s => s.AddRangeAsync("u", [Soup], None),
        ["keyed import"] = s => s.AddRangeIfAbsentAsync("u", [Soup], None),
        ["delete"] = s => s.DeleteAsync("u", "r-0", None),
        ["conditional delete"] = s => s.DeleteIfMatchAsync("u", "r-0", "\"1\"", None),
        ["seed"] = s => s.SeedSamplesOnceAsync("u", [Soup], None),
        ["restore"] = s => s.RestoreSamplesAsync("u", [Soup], None),
    };

    private static readonly Dictionary<string, Func<IIdempotencyStore, Task>> KeyCalls = new()
    {
        ["claim"] = s => s.TryCreateAsync(Key, None),
        ["read key"] = s => s.GetAsync("u", "idem-x", None),
        ["complete"] = s => s.TryReplaceAsync(Key, "\"1\"", None),
        ["release"] = s => s.ReleaseAsync("u", "idem-x", "\"1\"", None),
    };

    public static TheoryData<string> BoundaryCalls => [.. RecipeCalls.Keys, .. KeyCalls.Keys];

    [Theory]
    [MemberData(nameof(BoundaryCalls))]
    public async Task Every_call_through_a_boundary_has_the_limit_and_passes_on_its_token(string name)
    {
        Task call;
        UnansweredCalls calls;
        if (RecipeCalls.TryGetValue(name, out var recipeCall))
        {
            (var inner, calls) = UnansweredCalls.Of<IRecipeRepository>();
            call = recipeCall(new CosmosFailureTranslatingRecipeRepository(inner, _clock));
        }
        else
        {
            (var inner, calls) = UnansweredCalls.Of<IIdempotencyStore>();
            call = KeyCalls[name](new CosmosFailureTranslatingIdempotencyStore(inner, _clock));
        }

        await calls.Reached;
        _clock.Advance(CosmosCallLimit.MaxTime);

        await AssertUnavailable(call);
        Assert.True(calls.Token.IsCancellationRequested);
    }

    /// <summary>Those that hold their own calls to the limit, over the SDK; the first three go on to a second page.</summary>
    private static readonly Dictionary<string, Func<Container, TimeProvider, Task>> StoreCalls = new()
    {
        ["list"] = (c, t) => Recipes(c, t).ListVersionedByUserAsync("u", None),
        ["size check"] = (c, t) => Recipes(c, t).HoldsMoreThanAsync("u", long.MaxValue, new HashSet<string>(), None),
        ["read many"] = (c, t) => Recipes(c, t).GetManyAsync("u", ["r-0", "r-1", "r-2"], None),
        ["page"] = (c, t) => new CosmosRecipePages(c, t).ReadPageAsync("u", RecipeQuery.None, 10, null, None),
        ["delete all recipes"] = (c, t) => new CosmosUserDataEraser(c, t).DeleteAllRecipesAsync("u", None),
        ["delete all keys"] = (c, t) => new CosmosUserDataEraser(c, t).DeleteAllRecordsAsync("u", None),
        ["read document"] = (c, t) => new CosmosUserDocumentStore(c, t).GetAsync<ShoppingList>("u", "shopping-list", None),
        ["create document"] = (c, t) => new CosmosUserDocumentStore(c, t).TryCreateAsync("u", "shopping-list", ShoppingList.Empty, None),
        ["replace document"] = (c, t) => new CosmosUserDocumentStore(c, t).TryReplaceAsync("u", "shopping-list", ShoppingList.Empty, "\"1\"", None),
        ["delete document"] = (c, t) => new CosmosUserDocumentStore(c, t).DeleteAsync("u", "shopping-list", None),
        ["read share"] = (c, t) => new CosmosRecipeShareStore(c, t).GetAsync("u", "r-0", None),
        ["save share"] = (c, t) => new CosmosRecipeShareStore(c, t).TrySaveAsync(Share, null, None),
        ["replace share"] = (c, t) => new CosmosRecipeShareStore(c, t).TrySaveAsync(Share, "\"1\"", None),
        ["delete share"] = (c, t) => new CosmosRecipeShareStore(c, t).TryDeleteAsync("u", "r-0", "\"1\"", None),
        ["list shares"] = (c, t) => new CosmosRecipeShareStore(c, t).ListRecipeIdsAsync("u", None),
        ["add lookup"] = (c, t) => new CosmosRecipeShareStore(c, t).AddPendingLookupAsync(Lookup, None),
        ["confirm lookup"] = (c, t) => new CosmosRecipeShareStore(c, t).ConfirmLookupAsync(Lookup, None),
        ["read lookup"] = (c, t) => new CosmosRecipeShareStore(c, t).GetLookupAsync(Share.TokenHash, None),
        ["delete lookup"] = (c, t) => new CosmosRecipeShareStore(c, t).DeleteLookupAsync(Share.TokenHash, None),
    };

    private static CosmosFailureTranslatingRecipeRepository Recipes(Container container, TimeProvider clock) =>
        new(new CosmosRecipeRepository(container, clock), clock);

    public static TheoryData<string, int> UnansweredRequests
    {
        get
        {
            var data = new TheoryData<string, int>();
            foreach (var name in StoreCalls.Keys)
            {
                data.Add(name, 1);
            }

            foreach (var name in new[] { "list", "size check", "read many", "delete all recipes" })
            {
                data.Add(name, 2);
            }

            // Three pages of ids, then the first delete.
            data.Add("delete all recipes", 4);
            return data;
        }
    }

    [Theory]
    [MemberData(nameof(UnansweredRequests))]
    public async Task Every_other_store_call_has_the_limit(string name, int unanswered)
    {
        using var cosmos = new HeldCosmosContainer(count: 3);
        var reached = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        cosmos.BeforeAnswer = request =>
        {
            if (request < unanswered)
            {
                return Task.CompletedTask;
            }

            reached.TrySetResult();
            return new TaskCompletionSource().Task;
        };

        var call = StoreCalls[name](cosmos.Container, _clock);
        await reached.Task.WaitAsync(Soon);
        _clock.Advance(CosmosCallLimit.MaxTime);

        await AssertUnavailable(call);
    }

    /// <summary>Each answer takes three quarters of the limit, so the whole takes several times as long.</summary>
    [Fact]
    public async Task Work_made_of_many_answered_calls_is_not_cut_off()
    {
        using var cosmos = new HeldCosmosContainer(count: 3);
        cosmos.BeforeAnswer = _ => { _clock.Advance(Slow); return Task.CompletedTask; };
        var recipes = Recipes(cosmos.Container, _clock);

        Assert.Equal(3, await new CosmosUserDataEraser(cosmos.Container, _clock).DeleteAllRecipesAsync("u", None));
        Assert.Equal(3, (await recipes.ListVersionedByUserAsync("u", None)).Count);
        Assert.Equal(3, (await recipes.GetManyAsync("u", ["r-0", "r-1", "r-2"], None)).Count);
        Assert.False(await recipes.HoldsMoreThanAsync("u", long.MaxValue, new HashSet<string>(), None));
        Assert.Equal(3, (await new CosmosRecipePages(cosmos.Container, _clock).ReadPageAsync("u", RecipeQuery.None, 10, null, None))!.Recipes.Count);
    }

    [Fact]
    public async Task Listing_shares_is_not_cut_off_while_each_page_is_answered_in_time()
    {
        using var cosmos = new HeldCosmosContainer(count: 3);
        cosmos.BeforeAnswer = _ => { _clock.Advance(Slow); return Task.CompletedTask; };

        Assert.Equal(["r-0", "r-1", "r-2"], await new CosmosRecipeShareStore(cosmos.Container, _clock).ListRecipeIdsAsync("u", None));
    }

    [Fact]
    public async Task A_later_page_of_shares_that_is_not_answered_is_given_up_on_at_the_limit()
    {
        using var cosmos = new HeldCosmosContainer(count: 3);
        var reached = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        cosmos.BeforeAnswer = request =>
        {
            if (request < 2)
            {
                return Task.CompletedTask;
            }

            reached.TrySetResult();
            return new TaskCompletionSource().Task;
        };

        var call = new CosmosRecipeShareStore(cosmos.Container, _clock).ListRecipeIdsAsync("u", None);
        await reached.Task.WaitAsync(Soon);
        _clock.Advance(CosmosCallLimit.MaxTime);

        await AssertUnavailable(call);
    }

    public static TheoryData<Exception, bool> BeforeTheDatabase => new()
    {
        { new HttpRequestException("secret-host refused"), false },
        { new AuthenticationFailedException("secret detail"), true },
        { new CredentialUnavailableException("secret detail"), true },
    };

    [Theory]
    [MemberData(nameof(BeforeTheDatabase))]
    public void A_failed_lookup_or_credential_is_unavailable(Exception thrown, bool credentialFailed)
    {
        var translated = CosmosStoreFailures.Translate(thrown);

        Assert.NotNull(translated);
        Assert.Equal(RecipeStoreFailureKind.Unavailable, translated.Kind);
        Assert.Equal(credentialFailed, translated.CredentialFailed);
        Assert.Same(thrown, translated.InnerException);
        Assert.DoesNotContain("secret", translated.Message);
    }

    /// <summary>The SDK hands the credential's exception on as it is, which is why it has to be translated.</summary>
    [Fact]
    public async Task The_SDK_without_a_credential_is_unavailable()
    {
        var thrown = new CredentialUnavailableException("no identity");
        using var cosmos = new HeldCosmosContainer(count: 1, new HeldCosmosContainer.Credential(thrown));

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => Recipes(cosmos.Container, _clock).ListVersionedByUserAsync("u", None));

        Assert.True(error.CredentialFailed);
        Assert.IsType<CredentialUnavailableException>(error.InnerException);
    }
}
