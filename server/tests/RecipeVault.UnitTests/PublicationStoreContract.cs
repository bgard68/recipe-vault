using RecipeVault.Application.Publishing;
using RecipeVault.Application.Sharing;
using Xunit;

namespace RecipeVault.Tests;

/// <summary>
/// What every <see cref="IPublicationStore"/> must do, run as the same assertions against the in-memory
/// fake, the local-file store and Cosmos DB through the emulator (linked into the Cosmos test project).
/// Every test uses a fresh owner, so a shared store is fine.
/// </summary>
public abstract class PublicationStoreContract
{
    protected static readonly CancellationToken None = CancellationToken.None;

    protected abstract IPublicationStore Store { get; }

    protected static string NewOwner(string label) => $"{label}-{Guid.NewGuid():N}";

    protected static PublicPhoto Photo(int number)
    {
        var photo = TestJpeg.Photo(number);
        return new PublicPhoto(photo.Hash, photo.Bytes);
    }

    protected internal static Publication Make(string ownerId, string recipeId = "r-1", string title = "Toast", PublicPhoto? photo = null) => new(
        ownerId,
        recipeId,
        PublicRecipe.NewId(),
        InDemo: true,
        ForNewAccounts: false,
        IncludesNotes: true,
        "2026-01-02T03:04:05.000Z",
        new PublicRecipeContent(
            title, "Bread, heated.", "Breakfast", "Easy", 1, 3, 2, ["quick"], [new SharedIngredient("1", "2", "slices", "bread")],
            ["Toast it."], "Crème", "https://example.com/toast", photo?.Hash));

    protected async Task<VersionedPublication> SaveNewAsync(Publication publication, PublicPhoto? photo = null)
    {
        Assert.True(await Store.TrySaveAsync(publication, replaces: null, photo, None));
        return (await Store.GetAsync(publication.OwnerId, publication.RecipeId, None))!;
    }

    protected async Task<List<VersionedPublication>> OfAsync(string ownerId) =>
        (await Store.ListAsync(None)).Where(p => p.Publication.OwnerId == ownerId).ToList();

    protected Task<PublicPhoto?> PhotoOfAsync(Publication publication) =>
        Store.GetPhotoAsync(publication.OwnerId, publication.RecipeId, None);

    private static void AssertSame(Publication expected, Publication actual)
    {
        Assert.Equal(expected with { Content = actual.Content }, actual);
        Assert.True(expected.Content.Says(actual.Content));
    }

    [Fact]
    public async Task A_publication_is_read_back_whole_with_its_picture()
    {
        var photo = Photo(1);
        var publication = Make(NewOwner("pub-save"), photo: photo);
        Assert.Null(await Store.GetAsync(publication.OwnerId, "r-1", None));

        var stored = await SaveNewAsync(publication, photo);

        AssertSame(publication, stored.Publication);
        var listed = Assert.Single(await OfAsync(publication.OwnerId));
        AssertSame(publication, listed.Publication);
        Assert.Equal(stored.Version, listed.Version);
        var read = (await PhotoOfAsync(publication))!;
        Assert.Equal((photo.Hash, true), (read.Hash, photo.Jpeg.Span.SequenceEqual(read.Jpeg.Span)));
    }

    [Fact]
    public async Task Two_first_saves_at_once_leave_one_publication()
    {
        var ownerId = NewOwner("pub-race");

        var saved = await Task.WhenAll(Enumerable.Range(1, 4).Select(
            i => Store.TrySaveAsync(Make(ownerId, title: "Toast " + i, photo: Photo(i)), replaces: null, Photo(i), None)));

        Assert.Single(saved, won => won);
        var winner = Array.IndexOf(saved, true) + 1;
        var stored = Assert.Single(await OfAsync(ownerId)).Publication;
        Assert.Equal("Toast " + winner, stored.Content.Title);
        Assert.Equal(Photo(winner).Hash, (await PhotoOfAsync(stored))!.Hash);
    }

    [Fact]
    public async Task A_version_that_was_replaced_can_be_neither_replaced_nor_deleted()
    {
        var first = await SaveNewAsync(Make(NewOwner("pub-stale"), photo: Photo(1)), Photo(1));
        var second = first.Publication with { Content = first.Publication.Content with { Title = "Second", Photo = Photo(2).Hash } };
        Assert.True(await Store.TrySaveAsync(second, first, Photo(2), None));

        var third = second with { Content = second.Content with { Title = "Third", Photo = null } };
        Assert.False(await Store.TrySaveAsync(third, first, photo: null, None));
        Assert.False(await Store.TryDeleteAsync(first, None));

        AssertSame(second, (await Store.GetAsync(second.OwnerId, "r-1", None))!.Publication);
        Assert.Equal(Photo(2).Hash, (await PhotoOfAsync(second))!.Hash);
    }

    [Fact]
    public async Task Saving_without_a_picture_removes_the_one_that_was_public()
    {
        var first = await SaveNewAsync(Make(NewOwner("pub-no-photo"), photo: Photo(1)), Photo(1));

        var without = first.Publication with { Content = first.Publication.Content with { Photo = null } };
        Assert.True(await Store.TrySaveAsync(without, first, photo: null, None));

        Assert.Null(await PhotoOfAsync(without));
        AssertSame(without, Assert.Single(await OfAsync(without.OwnerId)).Publication);
    }

    [Fact]
    public async Task Deleting_takes_the_picture_too_and_again_changes_nothing()
    {
        var stored = await SaveNewAsync(Make(NewOwner("pub-delete"), photo: Photo(1)), Photo(1));

        Assert.True(await Store.TryDeleteAsync(stored, None));

        Assert.Empty(await OfAsync(stored.Publication.OwnerId));
        Assert.Null(await PhotoOfAsync(stored.Publication));
        Assert.True(await Store.TryDeleteAsync(stored, None));

        // One that was deleted is not brought back by an update that read it before.
        Assert.False(await Store.TrySaveAsync(stored.Publication, stored, Photo(1), None));
        Assert.Empty(await OfAsync(stored.Publication.OwnerId));
    }

    /// <summary>Every account has the same sample ids; and "a" + "bc" is not "ab" + "c".</summary>
    [Fact]
    public async Task Each_owner_and_recipe_has_a_publication_of_its_own()
    {
        var owner = NewOwner("pub-owners");
        var first = await SaveNewAsync(Make(owner, "seed-1", photo: Photo(1)), Photo(1));
        var second = await SaveNewAsync(Make(owner + "s", "seed-1"));
        var third = await SaveNewAsync(Make(owner, "sseed-1"));

        Assert.True(await Store.TryDeleteAsync(second, None));

        Assert.Equal(["seed-1", "sseed-1"], (await OfAsync(owner)).Select(p => p.Publication.RecipeId).Order(StringComparer.Ordinal));
        Assert.Equal(Photo(1).Hash, (await PhotoOfAsync(first.Publication))!.Hash);
        Assert.Null(await PhotoOfAsync(third.Publication));
    }

    [Fact]
    public async Task A_picture_other_than_the_one_named_is_refused()
    {
        var publication = Make(NewOwner("pub-mismatch"), photo: Photo(1));

        await Assert.ThrowsAsync<ArgumentException>(() => Store.TrySaveAsync(publication, replaces: null, Photo(2), None));
        await Assert.ThrowsAsync<ArgumentException>(() => Store.TrySaveAsync(publication, replaces: null, photo: null, None));

        Assert.Empty(await OfAsync(publication.OwnerId));
    }

    /// <summary>The recipe id comes from the request's path, and an id in the store may not hold these.</summary>
    [Fact]
    public async Task Any_recipe_id_will_do()
    {
        var publication = Make(NewOwner("pub-odd-id"), "a/b?c#d\\é " + new string('x', 300));

        await SaveNewAsync(publication);

        AssertSame(publication, Assert.Single(await OfAsync(publication.OwnerId)).Publication);
    }
}
