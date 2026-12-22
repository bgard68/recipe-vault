using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Kitchen;
using Xunit;

namespace RecipeVault.Tests;

/// <summary>
/// What every store of the per-user documents must do, run as the same assertions against the
/// in-memory fake, the local-file store and Cosmos DB through the emulator (linked into the Cosmos
/// test project), as <see cref="PagingAndErasureContract"/> is. Every test uses fresh user ids, so
/// a shared store (the Cosmos container) is fine.
/// </summary>
public abstract class UserDocumentStoreContract
{
    protected const string Plan = "meal-plan";
    protected const string List = "shopping-list";

    protected static readonly CancellationToken None = CancellationToken.None;

    protected abstract IUserDocumentStore Store { get; }

    protected static string NewUser(string label) => $"{label}-{Guid.NewGuid():N}";

    protected static MealPlan PlanOf(params string[] titles) =>
        new(titles.Select((title, i) => new MealPlanEntry($"e-{i}", "2026-12-24", "r-1", title, 4)).ToList());

    private static ShoppingList ListOf(string item) =>
        new([new ShoppingItem("i-1", "1½", "Tbsp", item, true, ["Crème brûlée", "<b>&'\""])]);

    private async Task<string?> TitleAsync(string userId) =>
        (await Store.GetAsync<MealPlan>(userId, Plan, None))?.Document.Entries.Single().Title;

    [Fact]
    public async Task A_document_never_saved_is_null_and_a_saved_one_comes_back_whole_with_its_version()
    {
        var user = NewUser("doc-round-trip");
        Assert.Null(await Store.GetAsync<ShoppingList>(user, List, None));

        var version = await Store.TryCreateAsync(user, List, ListOf("žluté papriky"), None);

        var stored = await Store.GetAsync<ShoppingList>(user, List, None);
        Assert.Equal(version, stored!.Version);
        Assert.Matches("^\"[^\"]+\"$", stored.Version);
        var item = Assert.Single(stored.Document.Items);
        Assert.Equal(("i-1", "1½", "Tbsp", "žluté papriky", true), (item.Id, item.Amount, item.Unit, item.Item, item.Checked));
        Assert.Equal(["Crème brûlée", "<b>&'\""], item.Sources);
    }

    [Fact]
    public async Task Only_the_current_version_can_be_replaced_and_every_write_gives_a_new_one()
    {
        var user = NewUser("doc-replace");
        var first = (await Store.TryCreateAsync(user, Plan, PlanOf("one"), None))!;

        var second = await Store.TryReplaceAsync(user, Plan, PlanOf("one"), first, None);

        // The same content again is still a new version, so a repeat of a saved write is refused.
        Assert.NotNull(second);
        Assert.NotEqual(first, second);
        Assert.Null(await Store.TryReplaceAsync(user, Plan, PlanOf("stale"), first, None));
        Assert.Null(await Store.TryCreateAsync(user, Plan, PlanOf("again"), None));
        Assert.Equal("one", await TitleAsync(user));
        Assert.Equal(second, (await Store.GetAsync<MealPlan>(user, Plan, None))!.Version);
    }

    [Fact]
    public async Task Of_first_saves_at_once_exactly_one_wins()
    {
        var user = NewUser("doc-first-race");

        var versions = await Task.WhenAll(Enumerable.Range(0, 6)
            .Select(i => Task.Run(() => Store.TryCreateAsync(user, Plan, PlanOf($"writer {i}"), None))));

        var winner = Assert.Single(Enumerable.Range(0, 6), i => versions[i] is not null);
        Assert.Equal($"writer {winner}", await TitleAsync(user));
    }

    [Fact]
    public async Task Of_replaces_of_one_version_at_once_exactly_one_wins()
    {
        var user = NewUser("doc-replace-race");
        var first = (await Store.TryCreateAsync(user, Plan, PlanOf("start"), None))!;

        var versions = await Task.WhenAll(Enumerable.Range(0, 6)
            .Select(i => Task.Run(() => Store.TryReplaceAsync(user, Plan, PlanOf($"writer {i}"), first, None))));

        var winner = Assert.Single(Enumerable.Range(0, 6), i => versions[i] is not null);
        Assert.Equal($"writer {winner}", await TitleAsync(user));
    }

    [Fact]
    public async Task Users_and_kinds_are_apart()
    {
        var user = NewUser("doc-mine");
        var other = NewUser("doc-theirs");
        var mine = (await Store.TryCreateAsync(user, Plan, PlanOf("mine"), None))!;

        Assert.Null(await Store.GetAsync<MealPlan>(other, Plan, None));
        Assert.Null(await Store.GetAsync<ShoppingList>(user, List, None));

        // Another user's version is no use against a document of one's own.
        Assert.NotNull(await Store.TryCreateAsync(other, Plan, PlanOf("theirs"), None));
        Assert.Null(await Store.TryReplaceAsync(other, Plan, PlanOf("crossed"), mine, None));
        Assert.Equal("mine", await TitleAsync(user));
        Assert.Equal("theirs", await TitleAsync(other));
    }

    [Fact]
    public async Task Delete_removes_the_users_document_of_that_kind_only_and_can_be_repeated()
    {
        var user = NewUser("doc-erase");
        var other = NewUser("doc-keep");
        var version = (await Store.TryCreateAsync(user, Plan, PlanOf("mine"), None))!;
        await Store.TryCreateAsync(user, List, ListOf("flour"), None);
        await Store.TryCreateAsync(other, Plan, PlanOf("theirs"), None);

        await Store.DeleteAsync(user, Plan, None);
        await Store.DeleteAsync(user, Plan, None);

        Assert.Null(await Store.GetAsync<MealPlan>(user, Plan, None));
        Assert.NotNull(await Store.GetAsync<ShoppingList>(user, List, None));
        Assert.Equal("theirs", await TitleAsync(other));

        // A tab that still holds the old version cannot bring the document back.
        Assert.Null(await Store.TryReplaceAsync(user, Plan, PlanOf("back"), version, None));
        Assert.Null(await Store.GetAsync<MealPlan>(user, Plan, None));
    }
}
