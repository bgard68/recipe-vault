using System.Globalization;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using Xunit;

namespace RecipeVault.Tests;

/// <summary>
/// What every store's paged list (<see cref="IRecipePageReader"/>) and "delete all my data"
/// (<see cref="IRecipeEraser"/>, <see cref="IIdempotencyEraser"/>) must do, run as the same
/// assertions against the in-memory fake, the local-file store and Cosmos DB through the emulator
/// (linked into the Cosmos test project), as <see cref="RecipeRepositoryContract"/> is. A separate
/// contract from that one, so the paging and erasure seams stay apart from the repository's.
/// Every test uses fresh user ids, so a shared store (the Cosmos container) is fine.
/// </summary>
public abstract class PagingAndErasureContract
{
    protected static readonly CancellationToken None = CancellationToken.None;

    protected abstract IRecipeRepository Store { get; }

    protected abstract IRecipePageReader Pages { get; }

    protected abstract IRecipeEraser RecipeEraser { get; }

    protected abstract IIdempotencyStore KeyStore { get; }

    protected abstract IIdempotencyEraser KeyEraser { get; }

    protected static string NewUser(string label) => $"{label}-{Guid.NewGuid():N}";

    protected static Recipe Make(string userId, string id, int minute, string category = "Breakfast", bool favorite = false) =>
        new(
            Id: id,
            UserId: userId,
            Title: "Toast " + id,
            Description: "Bread, heated.",
            Category: category,
            Difficulty: "Easy",
            PrepTime: 1,
            CookTime: 3,
            Servings: 1,
            Rating: 4,
            Favorite: favorite,
            Tags: ["quick"],
            Ingredients: [new Ingredient("i-1", "2", "slices", "bread")],
            Steps: ["Toast it."],
            Notes: string.Empty,
            ImageUrl: null,
            SourceUrl: null,
            CreatedAt: "2025-01-01T00:00:00.000Z",
            UpdatedAt: new DateTime(2025, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMinutes(minute)
                .ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture));

    /// <summary>Seven recipes, newest first r-7 ... r-1; odd ones are Dinner favourites.</summary>
    private async Task<List<string>> AddSevenAsync(string userId)
    {
        for (var i = 1; i <= 7; i++)
        {
            await Store.UpsertAsync(Make(userId, $"r-{i}", i, i % 2 == 1 ? "Dinner" : "Breakfast", favorite: i % 2 == 1), None);
        }

        return ["r-7", "r-6", "r-5", "r-4", "r-3", "r-2", "r-1"];
    }

    /// <summary>
    /// Whether a page can hold fewer than the limit and still have a next one. Cosmos DB's can
    /// (a filtered page reads a bounded number of chunks, and a page resumed with a larger limit
    /// reads chunks of the first page's size); offset paging's cannot.
    /// </summary>
    protected virtual bool PagesCanBeShort => false;

    /// <summary>Every page in turn until the store says there is no more (at most 50 pages).</summary>
    private async Task<List<string>> WalkAsync(string userId, RecipeQuery query, int limit) =>
        Ids(await WalkPagesAsync(userId, query, _ => limit, maxPages: 50));

    /// <summary>
    /// Every page in turn until the store says there is no more, asking for
    /// <paramref name="limitOfPage"/>(page number from 0) recipes per page, as a client that
    /// changes its page size part-way would.
    /// </summary>
    private async Task<List<RecipePage>> WalkPagesAsync(string userId, RecipeQuery query, Func<int, int> limitOfPage, int maxPages)
    {
        var pages = new List<RecipePage>();
        string? token = null;
        for (var pageNumber = 0; pageNumber < maxPages; pageNumber++)
        {
            var limit = limitOfPage(pageNumber);
            var page = await Pages.ReadPageAsync(userId, query, limit, token, None);
            Assert.NotNull(page);
            Assert.True(page.Recipes.Count <= limit);
            pages.Add(page);
            token = page.NextToken;
            if (token is null)
            {
                return pages;
            }

            if (!PagesCanBeShort)
            {
                // Every page but the last is full.
                Assert.Equal(limit, page.Recipes.Count);
            }
        }

        Assert.Fail($"The walk did not end within {maxPages} pages.");
        return pages;
    }

    private static List<string> Ids(IEnumerable<RecipePage> pages) => pages.SelectMany(p => p.Recipes).Select(r => r.Recipe.Id).ToList();

    private static List<string> Ids(IEnumerable<VersionedRecipe> recipes) => recipes.Select(r => r.Recipe.Id).ToList();

    /// <summary>
    /// <see cref="LongListSize"/> recipes, newest first r-260 ... r-001, added 20 at a time (small
    /// transactional batches on Cosmos DB, far below the large ones the emulator sometimes cuts
    /// off). Every 7th is a favourite; only the newest and the oldest are Dinner. Long enough for
    /// several of Cosmos DB's 50-document filtered chunks, and for a filtered page to use up all
    /// 5 of its chunks (250 documents) without finding a match.
    /// </summary>
    private async Task<List<string>> AddLongListAsync(string userId)
    {
        var recipes = Enumerable.Range(1, LongListSize)
            .Select(i => Make(
                userId,
                $"r-{i:000}",
                i,
                category: i is 1 or LongListSize ? "Dinner" : "Breakfast",
                favorite: i % 7 == 0))
            .ToList();
        foreach (var batch in recipes.Chunk(20))
        {
            await Store.AddRangeAsync(userId, batch, None);
        }

        return recipes.Select(r => r.Id).Reverse().ToList();
    }

    private const int LongListSize = 260;

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(7)]
    [InlineData(200)]
    public async Task A_walk_over_the_pages_gives_every_recipe_once_newest_first(int limit)
    {
        var user = NewUser("walk");
        var expected = await AddSevenAsync(user);

        Assert.Equal(expected, await WalkAsync(user, RecipeQuery.None, limit));
    }

    [Fact]
    public async Task A_filtered_walk_gives_exactly_what_the_unpaged_filter_gives()
    {
        var user = NewUser("filtered");
        await AddSevenAsync(user);
        var query = new RecipeQuery(Category: "Dinner", FavoritesOnly: true);
        var unpaged = query.Apply(await Store.ListVersionedByUserAsync(user, None)).Select(r => r.Recipe.Id).ToList();

        Assert.Equal(["r-7", "r-5", "r-3", "r-1"], unpaged);
        Assert.Equal(unpaged, await WalkAsync(user, query, 1));
        Assert.Equal(unpaged, await WalkAsync(user, query, 3));
        Assert.Equal(["r-4"], await WalkAsync(user, new RecipeQuery(Search: "TOAST R-4"), 2));
    }

    /// <summary>
    /// A list long enough to cross the store's internal chunks (Cosmos DB reads at least 50
    /// documents per round trip for a filtered page, at most 5 round trips per page). Each walk
    /// must give exactly what the unpaged list filtered the same way gives: every recipe once, in
    /// order. One list for all the walks, so the emulator writes it once.
    /// </summary>
    [Fact]
    public async Task Walks_over_a_long_list_give_every_recipe_once_in_order_across_chunks_and_changing_limits()
    {
        var user = NewUser("long");
        var all = await AddLongListAsync(user);
        var unpaged = await Store.ListVersionedByUserAsync(user, None);
        Assert.Equal(all, Ids(unpaged));
        int[] changingLimits = [7, 3, 50, 1, 200, 2];

        // A sparse filter in pages of 3: pages fill part-way through a chunk, and the next one
        // resumes there, both in the first chunk and in later ones read from the store's token.
        var favourites = new RecipeQuery(FavoritesOnly: true);
        var expectedFavourites = Ids(favourites.Apply(unpaged));
        Assert.Equal(37, expectedFavourites.Count);
        Assert.Equal(expectedFavourites, Ids(await WalkPagesAsync(user, favourites, _ => 3, maxPages: 200)));

        // Two matches 259 recipes apart: on Cosmos DB the second page reads its 5 chunks without a
        // match and must still say there is more.
        var dinnerPages = await WalkPagesAsync(user, new RecipeQuery(Category: "Dinner"), _ => 1, maxPages: 200);
        Assert.Equal(["r-260", "r-001"], Ids(dinnerPages));
        if (PagesCanBeShort)
        {
            Assert.Contains(dinnerPages, p => p.Recipes.Count == 0 && p.NextToken is not null);
        }

        // A client that changes the page size between pages, without and with a filter.
        Assert.Equal(all, Ids(await WalkPagesAsync(user, RecipeQuery.None, n => changingLimits[n % changingLimits.Length], maxPages: 200)));
        Assert.Equal(
            expectedFavourites,
            Ids(await WalkPagesAsync(user, favourites, n => changingLimits[n % changingLimits.Length], maxPages: 200)));
    }

    [Fact]
    public async Task Pages_carry_each_recipes_current_version()
    {
        var user = NewUser("versions");
        var saved = await Store.UpsertAsync(Make(user, "r-1", 1), None);

        var page = await Pages.ReadPageAsync(user, RecipeQuery.None, 5, null, None);

        Assert.Equal(saved.Version, Assert.Single(page!.Recipes).Version);
        Assert.Null(page.NextToken);
    }

    [Fact]
    public async Task Pages_hold_only_the_users_own_recipes_whatever_token_is_sent()
    {
        var owner = NewUser("owner");
        var other = NewUser("other");
        await AddSevenAsync(owner);
        await Store.UpsertAsync(Make(other, "theirs", 30), None);

        var ownersFirst = await Pages.ReadPageAsync(owner, RecipeQuery.None, 2, null, None);
        Assert.NotNull(ownersFirst!.NextToken);

        // The owner's own token, sent for the other user, never reaches the owner's partition.
        var crossed = await Pages.ReadPageAsync(other, RecipeQuery.None, 2, ownersFirst.NextToken, None);
        Assert.True(crossed is null || crossed.Recipes.All(r => r.Recipe.UserId == other));

        Assert.Equal(["theirs"], await WalkAsync(other, RecipeQuery.None, 1));
        Assert.Empty(await WalkAsync(NewUser("nobody"), RecipeQuery.None, 3));
    }

    [Theory]
    [InlineData("")]
    [InlineData("x")]
    [InlineData("-1")]
    [InlineData("1.2")]
    [InlineData("99999999")]
    [InlineData("2.0.not-a-continuation-token")]
    [InlineData("2.0.{\"broken\":")]
    public async Task A_token_the_store_did_not_issue_is_refused(string token)
    {
        var user = NewUser("garbage");
        await AddSevenAsync(user);

        Assert.Null(await Pages.ReadPageAsync(user, RecipeQuery.None, 2, token, None));
    }

    [Fact]
    public async Task Delete_all_removes_the_users_recipes_and_key_records_only_and_a_repeat_deletes_nothing()
    {
        var user = NewUser("erase");
        var other = NewUser("keep");
        await AddSevenAsync(user);
        await AddSevenAsync(other);
        Assert.True(await Store.SeedSamplesOnceAsync(user, [], None));
        var mine = await AddKeyRecordAsync(user, "erase-key-000000001");
        var theirs = await AddKeyRecordAsync(other, "erase-key-000000002");

        Assert.Equal(7, await RecipeEraser.DeleteAllRecipesAsync(user, None));
        Assert.Equal(1, await KeyEraser.DeleteAllRecordsAsync(user, None));

        Assert.Empty(await Store.ListVersionedByUserAsync(user, None));
        Assert.Equal(0, await Store.CountByUserAsync(user, None));
        Assert.Null(await KeyStore.GetAsync(user, mine, None));

        // The other user's data is untouched.
        Assert.Equal(7, await Store.CountByUserAsync(other, None));
        Assert.NotNull(await KeyStore.GetAsync(other, theirs, None));

        // The samples marker is neither, so it stays: the samples do not come back.
        Assert.False(await Store.SeedSamplesOnceAsync(user, [], None));

        Assert.Equal(0, await RecipeEraser.DeleteAllRecipesAsync(user, None));
        Assert.Equal(0, await KeyEraser.DeleteAllRecordsAsync(user, None));
    }

    private async Task<string> AddKeyRecordAsync(string userId, string key)
    {
        var record = new IdempotencyRecord(
            IdempotencyKey.RecordId(userId, IdempotentOperation.Create, key),
            userId,
            "create",
            "hash",
            IdempotencyRecord.Pending,
            DateTimeOffset.UtcNow,
            DateTimeOffset.UtcNow);
        Assert.NotNull(await KeyStore.TryCreateAsync(record, None));
        return record.Id;
    }
}
