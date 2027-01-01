using System.Text.Json;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.StoredForm;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// The most recipes one owner can make public, when several requests each saw room for one more. First
/// publications take turns by a document that is never there for anybody to see.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresPublicationLimitTests(PostgresFixture fixture)
{
    private const string Partition = "public:recipes";
    private const int Max = PublicationLimits.MaxPublications;

    private static readonly CancellationToken None = CancellationToken.None;

    private readonly PostgresPublicationStore _store = new(fixture.Database);

    private async Task<string> OwnerWithAsync(int publications)
    {
        var owner = TestRecipes.NewUserId("limit");
        for (var i = 1; i <= publications; i++)
        {
            Assert.True(await SaveAsync(owner, $"r-{i}"));
        }

        return owner;
    }

    private Task<bool> SaveAsync(string owner, string recipeId, CancellationToken cancellationToken = default) =>
        _store.TrySaveAsync(PublicationStoreContract.Make(owner, recipeId), replaces: null, photo: null, cancellationToken);

    private async Task<int> CountAsync(string owner) => (await _store.ListAsync(None)).Count(p => p.Publication.OwnerId == owner);

    private Task<long> TurnsLeftAsync() =>
        fixture.AdminValueAsync<long>("SELECT count(*) FROM recipevault.documents WHERE id = $1", PostgresPublicationLimit.TurnId);

    [Fact]
    public async Task Of_many_first_publications_at_once_only_as_many_are_stored_as_there_is_room_for()
    {
        var owner = await OwnerWithAsync(Max - 2);

        var saved = await Task.WhenAll(Enumerable.Range(1, 8).Select(i => Task.Run(() => SaveAsync(owner, $"new-{i}"))));

        Assert.Equal((2, Max), (saved.Count(won => won), await CountAsync(owner)));
        Assert.Equal(0, await TurnsLeftAsync());
    }

    /// <summary>The other request has stored the last one and not committed it yet.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_first_publication_waits_for_another_one_and_counts_it_only_if_that_is_stored(bool commits)
    {
        var owner = await OwnerWithAsync(Max - 1);
        var theirs = PublicationStoreContract.Make(owner, "theirs");
        var id = PublicationIds.RecordId(owner, "theirs");
        await using var holder = await Holder.StartAsync(fixture);
        await holder.InsertAsync(Partition, PostgresPublicationLimit.TurnId, "publication-turn");
        await holder.InsertAsync(
            Partition, id, "publication", JsonSerializer.Serialize(PublicationDocument.From(id, theirs), RecipeJson.Options));
        await holder.DeleteAsync(Partition, PostgresPublicationLimit.TurnId);

        var call = Task.Run(() => SaveAsync(owner, "mine"));
        await fixture.UntilBlockedAsync();
        await (commits ? holder.CommitAsync() : holder.DisposeAsync().AsTask());

        Assert.Equal((!commits, Max), (await call, await CountAsync(owner)));
        Assert.Equal(0, await TurnsLeftAsync());
    }

    [Fact]
    public async Task At_the_limit_an_update_and_another_owner_still_have_room_and_a_removal_makes_some()
    {
        var owner = await OwnerWithAsync(Max);
        Assert.False(await SaveAsync(owner, "one-more"));
        Assert.Equal(Max, await CountAsync(owner));

        var first = (await _store.GetAsync(owner, "r-1", None))!;
        Assert.True(await _store.TrySaveAsync(first.Publication with { ForNewAccounts = true }, first, photo: null, None));
        Assert.True(await SaveAsync(TestRecipes.NewUserId("other"), "r-1"));

        Assert.True(await _store.TryDeleteAsync((await _store.GetAsync(owner, "r-1", None))!, None));
        Assert.True(await SaveAsync(owner, "one-more"));
        Assert.Equal(Max, await CountAsync(owner));
    }

    /// <summary>What the owner is told: the store's "another one was first" makes the service look again and find the limit.</summary>
    [Fact]
    public async Task Two_requests_for_the_last_place_get_one_publication_and_one_refusal_that_says_why()
    {
        var owner = await OwnerWithAsync(Max - 1);
        var recipes = new PostgresRecipeRepository(fixture.Database, TimeProvider.System);
        await recipes.UpsertAsync(TestRecipes.Make(owner, "a"), None);
        await recipes.UpsertAsync(TestRecipes.Make(owner, "b"), None);
        var links = new PostgresBuiltInLinkStore(fixture.Database);
        var cache = new PublicRecipeCache(_store, new PublishingOwner(() => owner), TimeProvider.System, links);
        var removal = new PublicationRemovalService(_store, recipes, cache, links);
        var service = new PublicationService(
            _store, recipes, new RecipePhotoService(recipes, new PostgresRecipePhotoStore(fixture.Database), TimeProvider.System),
            removal, new PublicationLeftovers(recipes, removal), cache, TimeProvider.System, links);
        var choices = new PublicationChoices(InDemo: false, ForNewAccounts: true, Notes: null, Photo: null);

        // Held until both have read the list and stand at the turn.
        await using var holder = await Holder.StartAsync(fixture);
        await holder.InsertAsync(Partition, PostgresPublicationLimit.TurnId, "publication-turn");
        var calls = new[] { "a", "b" }.Select(id => Task.Run(() => service.PublishAsync(owner, id, choices, None))).ToList();
        await fixture.UntilBlockedAsync(count: 2);
        await holder.DisposeAsync();
        var results = await Task.WhenAll(calls);

        Assert.Single(results, r => r.Status == RecipeResultStatus.Ok);
        Assert.Equal(PublicationService.FullMessage, Assert.Single(results, r => r.Status == RecipeResultStatus.LimitReached).Error);
        Assert.Equal(Max, await CountAsync(owner));
    }

    /// <summary>No way to leave one is known, so this makes one: the turn is taken, nothing added, and the transaction kept.</summary>
    [Fact]
    public async Task A_turn_that_was_left_behind_is_in_the_way_for_a_minute_and_no_longer()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.UtcNow);
        var database = new PostgresDatabase(fixture.Source, clock);
        var store = new PostgresPublicationStore(database);
        var owner = await OwnerWithAsync(1);
        var taken = new DocumentWrite(PublicationIds.RecordId(owner, "r-1"), "publication", "{}");
        try
        {
            Assert.False(await database.WriteAsync(
                Partition, (documents, token) => PostgresPublicationLimit.InsertIfRoomAsync(documents, taken, owner, token), None));
            Assert.Equal(1, await TurnsLeftAsync());

            clock.Advance(PostgresPublicationLimit.TurnLifetime - TimeSpan.FromMilliseconds(1));
            await Assert.ThrowsAsync<InvalidOperationException>(
                () => store.TrySaveAsync(PublicationStoreContract.Make(owner, "r-2"), replaces: null, photo: null, None));
            clock.Advance(TimeSpan.FromMilliseconds(1));

            Assert.True(await store.TrySaveAsync(PublicationStoreContract.Make(owner, "r-2"), replaces: null, photo: null, None));
            Assert.Equal(0, await TurnsLeftAsync());
        }
        finally
        {
            await fixture.AdminAsync("DELETE FROM recipevault.documents WHERE id = $1", PostgresPublicationLimit.TurnId);
        }
    }

    [Fact]
    public async Task One_that_was_cancelled_while_it_waited_for_its_turn_holds_up_nobody()
    {
        var owner = TestRecipes.NewUserId("turn");
        using var cancel = new CancellationTokenSource();
        await using (var holder = await Holder.StartAsync(fixture))
        {
            await holder.InsertAsync(Partition, PostgresPublicationLimit.TurnId, "publication-turn");
            var call = Task.Run(() => SaveAsync(owner, "r-1", cancel.Token));
            await fixture.UntilBlockedAsync();
            await cancel.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => call);
        }

        Assert.Equal((0, 0L), (await CountAsync(owner), await TurnsLeftAsync()));
        Assert.True(await SaveAsync(owner, "r-1"));
    }
}
