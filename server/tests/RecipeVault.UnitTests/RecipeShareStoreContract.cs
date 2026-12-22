using RecipeVault.Application.Sharing;
using Xunit;

namespace RecipeVault.Tests;

/// <summary>
/// What every <see cref="IRecipeShareStore"/> must do, run as the same assertions against the
/// in-memory fake, the local-file store and Cosmos DB through the emulator (linked into the Cosmos
/// test project). Every test uses fresh user ids and hashes, so a shared store is fine.
/// </summary>
public abstract class RecipeShareStoreContract
{
    protected static readonly CancellationToken None = CancellationToken.None;

    protected abstract IRecipeShareStore Shares { get; }

    protected static string NewUser(string label) => $"{label}-{Guid.NewGuid():N}";

    protected static string NewHash() => ShareToken.Hash(ShareToken.New());

    private static RecipeShare Share(string userId, string recipeId = "r-1") =>
        new(userId, recipeId, NewHash(), "2026-01-02T03:04:05.000Z");

    [Fact]
    public async Task A_record_is_created_once_and_read_back_whole()
    {
        var share = Share(NewUser("create"));

        Assert.Null(await Shares.GetAsync(share.UserId, share.RecipeId, None));
        Assert.True(await Shares.TrySaveAsync(share, null, None));
        Assert.False(await Shares.TrySaveAsync(share with { TokenHash = NewHash() }, null, None));

        Assert.Equal(share, (await Shares.GetAsync(share.UserId, share.RecipeId, None))!.Share);
    }

    [Fact]
    public async Task A_record_is_replaced_only_at_the_version_that_was_read()
    {
        var first = Share(NewUser("replace"));
        await Shares.TrySaveAsync(first, null, None);
        var read = (await Shares.GetAsync(first.UserId, first.RecipeId, None))!;
        var second = first with { TokenHash = NewHash() };

        Assert.True(await Shares.TrySaveAsync(second, read.Version, None));
        Assert.False(await Shares.TrySaveAsync(first, read.Version, None));

        Assert.Equal(second, (await Shares.GetAsync(first.UserId, first.RecipeId, None))!.Share);
    }

    [Fact]
    public async Task A_replace_never_recreates_a_deleted_record()
    {
        var share = Share(NewUser("recreate"));
        await Shares.TrySaveAsync(share, null, None);
        var read = (await Shares.GetAsync(share.UserId, share.RecipeId, None))!;
        Assert.True(await Shares.TryDeleteAsync(share.UserId, share.RecipeId, read.Version, None));

        Assert.False(await Shares.TrySaveAsync(share, read.Version, None));
        Assert.Null(await Shares.GetAsync(share.UserId, share.RecipeId, None));
    }

    [Fact]
    public async Task A_delete_needs_the_current_version_and_one_already_done_is_fine()
    {
        var share = Share(NewUser("delete"));
        await Shares.TrySaveAsync(share, null, None);
        var old = (await Shares.GetAsync(share.UserId, share.RecipeId, None))!.Version;
        await Shares.TrySaveAsync(share with { TokenHash = NewHash() }, old, None);
        var current = (await Shares.GetAsync(share.UserId, share.RecipeId, None))!.Version;

        Assert.False(await Shares.TryDeleteAsync(share.UserId, share.RecipeId, old, None));
        Assert.True(await Shares.TryDeleteAsync(share.UserId, share.RecipeId, current, None));
        Assert.True(await Shares.TryDeleteAsync(share.UserId, share.RecipeId, current, None));
    }

    [Fact]
    public async Task Records_belong_to_one_user()
    {
        var mine = Share(NewUser("mine"));
        var theirs = Share(NewUser("theirs"));
        await Shares.TrySaveAsync(mine, null, None);
        await Shares.TrySaveAsync(mine with { RecipeId = "r-2" }, null, None);
        await Shares.TrySaveAsync(theirs, null, None);

        Assert.Equal(["r-1", "r-2"], (await Shares.ListRecipeIdsAsync(mine.UserId, None)).Order(StringComparer.Ordinal));
        Assert.Equal(theirs, (await Shares.GetAsync(theirs.UserId, "r-1", None))!.Share);
        Assert.Null(await Shares.GetAsync(theirs.UserId, "r-2", None));
        Assert.Empty(await Shares.ListRecipeIdsAsync(NewUser("nobody"), None));
    }

    [Theory]
    [InlineData("../other?x=1#y")]
    [InlineData("a\\b/c")]
    [InlineData("\u202e\u0000\n")]
    public async Task Any_text_from_the_path_is_a_safe_recipe_id(string recipeId)
    {
        var userId = NewUser("odd-id");

        Assert.Null(await Shares.GetAsync(userId, recipeId, None));
        Assert.Null(await Shares.GetAsync(userId, recipeId + new string('x', 3000), None));
    }

    [Fact]
    public async Task A_lookup_can_be_read_while_pending_and_once_confirmed_until_it_is_deleted()
    {
        var lookup = new ShareLookup(NewHash(), NewUser("lookup"), "r-1");
        Assert.Null(await Shares.GetLookupAsync(lookup.TokenHash, None));

        await Shares.AddPendingLookupAsync(lookup, None);
        Assert.Equal(lookup, await Shares.GetLookupAsync(lookup.TokenHash, None));
        Assert.True(await Shares.ConfirmLookupAsync(lookup, None));
        Assert.Equal(lookup, await Shares.GetLookupAsync(lookup.TokenHash, None));

        await Shares.DeleteLookupAsync(lookup.TokenHash, None);
        await Shares.DeleteLookupAsync(lookup.TokenHash, None);
        Assert.Null(await Shares.GetLookupAsync(lookup.TokenHash, None));
    }

    /// <summary>What keeps a link that was replaced or turned off from coming back.</summary>
    [Fact]
    public async Task Confirming_never_recreates_a_deleted_lookup()
    {
        var lookup = new ShareLookup(NewHash(), NewUser("gone"), "r-1");
        await Shares.AddPendingLookupAsync(lookup, None);
        await Shares.DeleteLookupAsync(lookup.TokenHash, None);

        Assert.False(await Shares.ConfirmLookupAsync(lookup, None));
        Assert.Null(await Shares.GetLookupAsync(lookup.TokenHash, None));
    }
}
