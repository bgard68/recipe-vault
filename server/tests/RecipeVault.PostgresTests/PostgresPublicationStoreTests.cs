using RecipeVault.Application.Publishing;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.StoredForm;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// The publications in PostgreSQL: <see cref="PublicationStoreContract"/>, the two documents as stored, two
/// owners, and two connections at the critical point. The limit has <see cref="PostgresPublicationLimitTests"/>.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresPublicationStoreTests(PostgresFixture fixture) : PublicationStoreContract
{
    private const string Partition = "public:recipes";

    private readonly PostgresRecipeRepository _recipes = new(fixture.Database, TimeProvider.System);

    protected override IPublicationStore Store { get; } = new PostgresPublicationStore(fixture.Database);

    private static string IdOf(Publication publication) => PublicationIds.RecordId(publication.OwnerId, publication.RecipeId);

    private Task<string> RowsAsync(Publication publication) =>
        fixture.AdminValueAsync<string>(
            "SELECT coalesce(string_agg(d::text, chr(10) ORDER BY id), '') FROM recipevault.documents d WHERE partition = $1 AND id LIKE $2",
            Partition, IdOf(publication) + "%");

    private Task<VersionedPublication> SaveWithPhotoAsync(string label) => SaveNewAsync(Make(NewOwner(label), photo: Photo(1)), Photo(1));

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task The_content_and_the_picture_are_two_documents_and_the_picture_names_nobody(bool appPhoto)
    {
        var saved = await SaveNewAsync(Make(NewOwner("pub-doc"), photo: Photo(1)) with { AppPhoto = appPhoto }, Photo(1));
        var id = IdOf(saved.Publication);

        var content = await fixture.StoredAsync(Partition, id);
        var picture = await fixture.StoredAsync(Partition, id + "-photo");

        Assert.Matches("^publication-[0-9a-f]{64}$", id);
        Assert.Equal(
            (id, Partition, "publication", saved.Publication.OwnerId, "r-1"),
            ((string)content["id"]!, (string)content["userId"]!, (string)content["docType"]!, (string)content["ownerId"]!, (string)content["recipeId"]!));
        Assert.Equal(appPhoto, content.ContainsKey("appPhoto"));
        Assert.Equal(
            $$"""{"id":"{{id}}-photo","userId":"public:recipes","docType":"publication-photo","hash":"{{Photo(1).Hash}}"}""", picture.ToJsonString());
        Assert.Equal(
            Photo(1).Jpeg.ToArray(),
            await fixture.AdminValueAsync<byte[]>("SELECT data FROM recipevault.documents WHERE partition = $1 AND id = $2", Partition, id + "-photo"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task One_that_lost_its_picture_can_still_be_updated_and_deleted(bool delete)
    {
        var saved = await SaveWithPhotoAsync("pub-lost");
        await fixture.AdminAsync("DELETE FROM recipevault.documents WHERE partition = $1 AND id = $2", Partition, IdOf(saved.Publication) + "-photo");

        var without = saved.Publication with { Content = saved.Publication.Content with { Photo = null } };
        Assert.True(delete ? await Store.TryDeleteAsync(saved, None) : await Store.TrySaveAsync(without, saved, photo: null, None));

        Assert.Equal(delete, await RowsAsync(without) == string.Empty);
    }

    [Fact]
    public async Task No_method_reaches_another_owners_publication()
    {
        var victim = await SaveWithPhotoAsync("victim");
        await _recipes.UpsertAsync(TestRecipes.Make(victim.Publication.OwnerId, "r-1"), None);
        var mine = victim.Publication with { OwnerId = NewOwner("me"), PublicId = PublicRecipe.NewId() };

        await PostgresSharedStoreSteps.AssertEveryMethodLeavesAsync<IPublicationStore>(
            async () => await RowsAsync(victim.Publication) + await fixture.EverythingOfAsync(victim.Publication.OwnerId),
            (nameof(IPublicationStore.GetAsync), async () => Assert.Null(await Store.GetAsync(mine.OwnerId, "r-1", None))),
            (nameof(IPublicationStore.GetPhotoAsync), async () => Assert.Null(await Store.GetPhotoAsync(mine.OwnerId, "r-1", None))),
            (nameof(IPublicationStore.TrySaveAsync), async () => Assert.False(await Store.TrySaveAsync(mine, victim, Photo(1), None))),
            (nameof(IPublicationStore.TryDeleteAsync), async () => Assert.True(await Store.TryDeleteAsync(new(mine, victim.Version), None))),
            (nameof(IPublicationStore.TrySaveAsync), async () => Assert.True(await Store.TrySaveAsync(mine, replaces: null, Photo(1), None))),
            (nameof(IPublicationStore.TryDeleteAsync), async () => Assert.True(
                await Store.TryDeleteAsync((await Store.GetAsync(mine.OwnerId, "r-1", None))!, None))),

            // Everybody's by its contract; only what an owner made public is in it.
            (nameof(IPublicationStore.ListAsync), async () => Assert.Contains(await Store.ListAsync(None), p => p.Version == victim.Version)));
    }

    /// <summary>Even a user whose id were the partition's name could not reach one.</summary>
    [Fact]
    public async Task Publications_are_not_recipes()
    {
        var saved = await SaveWithPhotoAsync("pub-hidden");
        var id = IdOf(saved.Publication);

        Assert.Empty(await _recipes.ListVersionedByUserAsync(Partition, None));
        Assert.Null(await _recipes.GetForUpdateAsync(Partition, id, None));
        Assert.False(await _recipes.DeleteAsync(Partition, id, None));
        Assert.Equal(0, await new PostgresRecipeEraser(fixture.Database).DeleteAllRecipesAsync(Partition, None));
        Assert.Equal(saved.Version, (await Store.GetAsync(saved.Publication.OwnerId, "r-1", None))!.Version);
    }

    [Fact]
    public async Task Removing_all_of_an_owner_takes_the_copies_the_pictures_and_the_links_and_leaves_another_owners()
    {
        var links = new PostgresBuiltInLinkStore(fixture.Database);
        if (await links.GetAsync(None) is { } left)
        {
            Assert.True(await links.TryDeleteAsync(left, None));
        }

        var other = await SaveWithPhotoAsync("other");
        var owner = NewOwner("erase");
        var first = await SaveNewAsync(Make(owner, "r-1", photo: Photo(1)), Photo(1));
        var second = await SaveNewAsync(Make(owner, "r-2"));
        Assert.True(await links.TrySaveAsync(new BuiltInLinks(owner, new Dictionary<string, BuiltInLink> { ["seed-a"] = new("r-1", false, null, []) }), null, None));
        var cache = new PublicRecipeCache(Store, new PublishingOwner(() => owner), TimeProvider.System, links);
        var removal = new PublicationRemovalService(Store, _recipes, cache, links);

        await removal.RemoveAsync(owner, "r-1", None);
        Assert.Equal((string.Empty, true), (await RowsAsync(first.Publication), await RowsAsync(second.Publication) != string.Empty));
        await removal.RemoveAllAsync(owner, None);

        Assert.Equal(string.Empty, await RowsAsync(second.Publication));
        Assert.Null(await links.GetAsync(None));
        Assert.Equal(Photo(1).Hash, (await PhotoOfAsync(other.Publication))!.Hash);
    }

    [Theory]
    [InlineData("save", false, false)]
    [InlineData("save", true, false)]
    [InlineData("delete", false, false)]
    [InlineData("delete", true, true)]
    public async Task A_call_behind_a_change_or_a_delete_writes_nothing_neither_the_picture(string call, bool deleted, bool expected)
    {
        var stored = await SaveWithPhotoAsync("pub-behind");
        var id = IdOf(stored.Publication);
        await using var holder = await Holder.StartAsync(fixture);
        await (deleted ? holder.DeleteAsync(Partition, id) : holder.ChangeAsync(Partition, id));
        if (deleted)
        {
            await holder.DeleteAsync(Partition, id + "-photo");
        }

        var lost = stored.Publication with { Content = stored.Publication.Content with { Title = "Lost", Photo = Photo(2).Hash } };
        Assert.Equal(expected, await fixture.BehindAsync(holder, () => call == "save"
            ? Store.TrySaveAsync(lost, stored, Photo(2), None)
            : Store.TryDeleteAsync(stored, None)));

        var left = await Store.GetAsync(stored.Publication.OwnerId, "r-1", None);
        Assert.Equal(deleted ? (null, null) : ("Toast", "\"theirs\""), (left?.Publication.Content.Title, left?.Version));
        Assert.Equal(deleted ? null : Photo(1).Hash, (await PhotoOfAsync(stored.Publication))?.Hash);
    }

    /// <summary>The publication is changed first. When its picture then cannot be, the publication is as it was.</summary>
    [Theory]
    [InlineData("save")]
    [InlineData("delete")]
    public async Task A_call_given_up_between_the_two_documents_changes_neither(string call)
    {
        var stored = await SaveWithPhotoAsync("pub-half");
        var before = await RowsAsync(stored.Publication);
        using var cancel = new CancellationTokenSource();
        await using var holder = await Holder.StartAsync(fixture);
        await holder.ChangeAsync(Partition, IdOf(stored.Publication) + "-photo");

        var changed = stored.Publication with { Content = stored.Publication.Content with { Title = "Half", Photo = Photo(2).Hash } };
        var answer = Task.Run(() => call == "save"
            ? Store.TrySaveAsync(changed, stored, Photo(2), cancel.Token)
            : Store.TryDeleteAsync(stored, cancel.Token));
        await fixture.UntilBlockedAsync();
        await cancel.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => answer);
        await holder.DisposeAsync();
        Assert.Equal(before, await RowsAsync(stored.Publication));
    }

    [Fact]
    public async Task Changes_and_deletes_at_once_leave_a_publication_with_its_own_picture_or_nothing()
    {
        for (var round = 0; round < 20; round++)
        {
            var stored = await SaveWithPhotoAsync("pub-mixed");
            var second = stored.Publication with { Content = stored.Publication.Content with { Photo = Photo(2).Hash } };

            var won = await Task.WhenAll(
                Task.Run(() => Store.TrySaveAsync(second, stored, Photo(2), None)),
                Task.Run(() => Store.TryDeleteAsync(stored, None)));

            Assert.Single(won, done => done);
            Assert.Equal(won[0] ? Photo(2).Hash : null, (await PhotoOfAsync(second))?.Hash);
            Assert.Equal(won[1], await RowsAsync(second) == string.Empty);
        }
    }
}
