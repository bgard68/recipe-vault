using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.StoredForm;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>The shares with two connections at the critical point, and the whole life of a link.</summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresRecipeShareStoreRaceTests(PostgresFixture fixture)
{
    private static readonly CancellationToken None = CancellationToken.None;

    private static readonly string RecordId = ShareIds.RecordId("r-1");

    private readonly PostgresRecipeRepository _recipes = new(fixture.Database, TimeProvider.System);
    private readonly PostgresRecipeShareStore _shares = new(fixture.Database, TimeProvider.System);

    private RecipeSharingService Sharing => new(_recipes, _shares);

    private SharedRecipeReader Reader => new(_recipes, _shares);

    private static RecipeShare NewShare(string label) =>
        new(TestRecipes.NewUserId(label), "r-1", ShareToken.Hash(ShareToken.New()), "2026-01-02T03:04:05.000Z");

    private static string PartitionOf(string token) => "share:" + ShareToken.Hash(token);

    private async Task<(RecipeShare Share, string Version)> SaveAsync(string label)
    {
        var share = NewShare(label);
        Assert.True(await _shares.TrySaveAsync(share, null, None));
        return (share, (await _shares.GetAsync(share.UserId, "r-1", None))!.Version);
    }

    private async Task<(string UserId, string Token)> ShareOneAsync(string label)
    {
        var userId = TestRecipes.NewUserId(label);
        await _recipes.UpsertAsync(TestRecipes.Make(userId, "r-1"), None);
        return (userId, (await Sharing.TurnOnAsync(userId, "r-1", None)).Token!);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_first_save_waits_for_another_one_and_loses_only_if_that_is_stored(bool commits)
    {
        var share = NewShare("first");
        await using var holder = await Holder.StartAsync(fixture);
        await holder.InsertAsync(share.UserId, RecordId, "share");

        var call = Task.Run(() => _shares.TrySaveAsync(share, null, None));
        await fixture.UntilBlockedAsync();
        await (commits ? holder.CommitAsync() : holder.DisposeAsync().AsTask());

        Assert.Equal(!commits, await call);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_replace_behind_a_change_or_a_delete_is_refused_and_writes_nothing(bool deleted)
    {
        var (share, version) = await SaveAsync("replace");
        await using var holder = await Holder.StartAsync(fixture);
        await (deleted ? holder.DeleteAsync(share.UserId, RecordId) : holder.ChangeAsync(share.UserId, RecordId));

        Assert.False(await fixture.BehindAsync(holder, () => _shares.TrySaveAsync(share with { TokenHash = "lost" }, version, None)));

        Assert.Equal(deleted ? null : share, (await _shares.GetAsync(share.UserId, "r-1", None))?.Share);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_delete_behind_a_change_is_refused_and_behind_a_delete_it_is_done(bool deleted)
    {
        var (share, version) = await SaveAsync("delete");
        await using var holder = await Holder.StartAsync(fixture);
        await (deleted ? holder.DeleteAsync(share.UserId, RecordId) : holder.ChangeAsync(share.UserId, RecordId));

        Assert.Equal(deleted, await fixture.BehindAsync(holder, () => _shares.TryDeleteAsync(share.UserId, "r-1", version, None)));

        Assert.Equal(deleted ? 0 : 1, await fixture.RowsOfAsync(share.UserId));
    }

    /// <summary>Sharing was turned off while it was being turned on: the link must not come back.</summary>
    [Fact]
    public async Task A_confirmation_behind_a_delete_brings_nothing_back()
    {
        var lookup = new ShareLookup(ShareToken.Hash(ShareToken.New()), TestRecipes.NewUserId("confirm"), "r-1");
        await _shares.AddPendingLookupAsync(lookup, None);
        await using var holder = await Holder.StartAsync(fixture);
        await holder.DeleteAsync(lookup.Partition, ShareIds.LookupId);

        Assert.False(await fixture.BehindAsync(holder, () => _shares.ConfirmLookupAsync(lookup, None)));

        Assert.Equal(0, await fixture.RowsOfAsync(lookup.Partition));
    }

    [Fact]
    public async Task Of_replacements_at_once_at_most_one_link_works_and_no_lookup_is_left_over()
    {
        for (var round = 0; round < 10; round++)
        {
            var (userId, old) = await ShareOneAsync("share-race");

            var results = await Task.WhenAll(Enumerable.Range(0, 3).Select(_ => Task.Run(() => Sharing.TurnOnAsync(userId, "r-1", None))));

            Assert.Null(await Reader.ReadAsync(old, None));
            Assert.Equal(0, await fixture.RowsOfAsync(PartitionOf(old)));
            var working = 0;
            foreach (var token in results.Select(r => r.Token).OfType<string>())
            {
                var works = await Reader.ReadAsync(token, None) is not null;
                working += works ? 1 : 0;
                Assert.Equal(works ? 1 : 0, await fixture.RowsOfAsync(PartitionOf(token)));
            }

            Assert.InRange(working, 0, 1);
        }
    }

    [Fact]
    public async Task A_link_works_until_it_is_replaced_and_the_new_one_until_it_is_turned_off()
    {
        var (userId, old) = await ShareOneAsync("share-life");
        Assert.Equal("Toast", (await Reader.ReadAsync(old, None))!.Title);

        var current = (await Sharing.TurnOnAsync(userId, "r-1", None)).Token!;
        Assert.Null(await Reader.ReadAsync(old, None));
        Assert.NotNull(await Reader.ReadAsync(current, None));

        await Sharing.TurnOffAsync(userId, "r-1", None);
        Assert.Null(await Reader.ReadAsync(current, None));
        Assert.Equal((0, 0, 1), (await fixture.RowsOfAsync(PartitionOf(old)), await fixture.RowsOfAsync(PartitionOf(current)), await fixture.RowsOfAsync(userId)));
    }

    /// <summary>The steps of "delete my data" that concern sharing, with the PostgreSQL stores.</summary>
    [Fact]
    public async Task Deleting_all_recipes_takes_the_records_and_the_lookups_and_leaves_another_users()
    {
        var (other, othersToken) = await ShareOneAsync("other");
        var (userId, token) = await ShareOneAsync("share-erase");

        await Sharing.TurnOffAllAsync(userId, None);
        Assert.Equal(1, await new PostgresRecipeEraser(fixture.Database).DeleteAllRecipesAsync(userId, None));
        await Sharing.TurnOffAllAsync(userId, None);

        Assert.Null(await Reader.ReadAsync(token, None));
        Assert.Equal((0, 0), (await fixture.RowsOfAsync(userId), await fixture.RowsOfAsync(PartitionOf(token))));
        Assert.NotNull(await Reader.ReadAsync(othersToken, None));
        Assert.Equal(["r-1"], await _shares.ListRecipeIdsAsync(other, None));
    }

    [Fact]
    public async Task A_cancelled_call_stops_and_stores_nothing()
    {
        var share = NewShare("cancel");
        using var cancel = new CancellationTokenSource();
        await using var holder = await Holder.StartAsync(fixture);
        await holder.InsertAsync(share.UserId, RecordId, "share");

        var call = Task.Run(() => _shares.TrySaveAsync(share, null, cancel.Token));
        await fixture.UntilBlockedAsync();
        await cancel.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => call);
        await holder.DisposeAsync();
        Assert.Equal(0, await fixture.RowsOfAsync(share.UserId));
    }
}
