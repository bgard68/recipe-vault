using RecipeVault.Application.Publishing;
using Xunit;

namespace RecipeVault.Tests;

/// <summary>
/// What every <see cref="IBuiltInLinkStore"/> must do, run as the same assertions against the in-memory
/// fake, the local-file store and Cosmos DB through the emulator. There is one document for the whole
/// store, so every test first removes what another left.
/// </summary>
public abstract class BuiltInLinkStoreContract
{
    protected static readonly CancellationToken None = CancellationToken.None;

    protected abstract IBuiltInLinkStore Store { get; }

    protected static BuiltInLinks Make(string ownerId = "owner", string recipeId = "r-1") => new(
        ownerId,
        new Dictionary<string, BuiltInLink>(StringComparer.Ordinal)
        {
            ["seed-chili"] = new(recipeId, Hidden: false, "0123456789abcdef", ["r-2", "r-3"]),
            ["seed-soup"] = new(RecipeId: null, Hidden: true, CopiedPhoto: null, []),
        });

    protected async Task StartEmptyAsync()
    {
        if (await Store.GetAsync(None) is { } left)
        {
            Assert.True(await Store.TryDeleteAsync(left, None));
        }
    }

    protected async Task<VersionedBuiltInLinks> SaveNewAsync(BuiltInLinks links)
    {
        await StartEmptyAsync();
        Assert.True(await Store.TrySaveAsync(links, replaces: null, None));
        return (await Store.GetAsync(None))!;
    }

    protected static void AssertSame(BuiltInLinks expected, BuiltInLinks actual)
    {
        Assert.Equal(expected.OwnerId, actual.OwnerId);
        Assert.Equal(expected.Links.Keys.Order(StringComparer.Ordinal), actual.Links.Keys.Order(StringComparer.Ordinal));
        foreach (var (id, link) in expected.Links)
        {
            Assert.Equal(link.KeepBoth, actual.Links[id].KeepBoth);
            Assert.Equal(link, actual.Links[id] with { KeepBoth = link.KeepBoth });
        }
    }

    [Fact]
    public async Task The_links_are_read_back_whole()
    {
        await StartEmptyAsync();
        Assert.Null(await Store.GetAsync(None));

        var stored = await SaveNewAsync(Make());

        AssertSame(Make(), stored.Value);
        Assert.Equal(stored.Version, (await Store.GetAsync(None))!.Version);
    }

    [Fact]
    public async Task Two_first_saves_at_once_leave_one()
    {
        await StartEmptyAsync();

        var saved = await Task.WhenAll(Enumerable.Range(1, 4).Select(i => Store.TrySaveAsync(Make(recipeId: $"r-{i}"), replaces: null, None)));

        Assert.Single(saved, won => won);
        AssertSame(Make(recipeId: $"r-{Array.IndexOf(saved, true) + 1}"), (await Store.GetAsync(None))!.Value);
    }

    [Fact]
    public async Task A_version_that_was_replaced_can_be_neither_replaced_nor_deleted()
    {
        var first = await SaveNewAsync(Make());
        Assert.True(await Store.TrySaveAsync(Make(recipeId: "second"), first, None));

        Assert.False(await Store.TrySaveAsync(Make(recipeId: "third"), first, None));
        Assert.False(await Store.TryDeleteAsync(first, None));

        AssertSame(Make(recipeId: "second"), (await Store.GetAsync(None))!.Value);
    }

    /// <summary>An entry left out is gone, and so is everything of the owner before.</summary>
    [Fact]
    public async Task A_save_replaces_everything_also_somebody_elses()
    {
        var first = await SaveNewAsync(Make());
        var next = new BuiltInLinks(
            "next-owner", new Dictionary<string, BuiltInLink> { ["seed-dip"] = new("r-9", Hidden: false, CopiedPhoto: null, []) });

        Assert.True(await Store.TrySaveAsync(next, first, None));
        AssertSame(next, (await Store.GetAsync(None))!.Value);

        var empty = next with { Links = new Dictionary<string, BuiltInLink>() };
        Assert.True(await Store.TrySaveAsync(empty, await Store.GetAsync(None), None));
        AssertSame(empty, (await Store.GetAsync(None))!.Value);
    }

    [Fact]
    public async Task Deleting_again_changes_nothing_and_an_old_version_does_not_come_back()
    {
        var stored = await SaveNewAsync(Make());

        Assert.True(await Store.TryDeleteAsync(stored, None));
        Assert.Null(await Store.GetAsync(None));
        Assert.True(await Store.TryDeleteAsync(stored, None));

        Assert.False(await Store.TrySaveAsync(Make(), stored, None));
        Assert.Null(await Store.GetAsync(None));
    }
}
