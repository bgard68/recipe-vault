using System.Net;
using Microsoft.Extensions.Logging;
using RecipeVault.Application.Sharing;
using RecipeVault.WebApi.Hosting;
using Xunit;
using static RecipeVault.ApiTests.SharingApi;

namespace RecipeVault.ApiTests;

/// <summary>
/// <c>Sharing:BlockedLinks</c>, with which the site's owner takes down one reported link. A blocked
/// link gets the answer of one that never existed; a mistake in the list pauses all sharing.
/// </summary>
public sealed class BlockedLinksTests
{
    private const string Setting = "Sharing:BlockedLinks";
    private const string Warning = "Sharing:BlockedLinks has an invalid entry or too many entries, so sharing recipes is off.";
    private static readonly string Hash = ShareToken.Hash(Unknown);

    /// <summary>Makes a link straight in the store of an API that is already running, with a token known beforehand.</summary>
    private static async Task<string> AddLink(TestApi api, string token, string recipeId = "r-1")
    {
        var share = new RecipeShare(Me, recipeId, ShareToken.Hash(token), Private(Me).CreatedAt);
        var lookup = new ShareLookup(share.TokenHash, Me, recipeId);
        await api.ShareStore.AddPendingLookupAsync(lookup, CancellationToken.None);
        Assert.True(await api.ShareStore.TrySaveAsync(share, null, CancellationToken.None));
        Assert.True(await api.ShareStore.ConfirmLookupAsync(lookup, CancellationToken.None));
        return token;
    }

    private static string Hashes(int count) =>
        string.Join(',', Enumerable.Range(0, count).Select(_ => ShareToken.Hash(ShareToken.New())));

    [Fact]
    public async Task A_blocked_link_answers_as_one_that_never_existed_without_a_store_read_and_others_work()
    {
        var blocked = ShareToken.New();
        using var api = Api((Setting, ShareToken.Hash(blocked)));
        api.Repository.Add(Private(Me, "r-2"));
        await AddLink(api, blocked);
        var other = await AddLink(api, ShareToken.New(), "r-2");
        var expected = await Fingerprint(await Open(api, Unknown));
        Assert.StartsWith("404", expected, StringComparison.Ordinal);
        api.ShareStore.ResetCalls();

        Assert.Equal(expected, await Fingerprint(await Open(api, blocked)));

        Assert.Equal(0, api.ShareStore.Calls);
        Assert.Equal(HttpStatusCode.OK, (await Open(api, other)).StatusCode);
    }

    /// <summary>What the block does not do, as docs/setup.md says: the recipe's owner can make another link.</summary>
    [Fact]
    public async Task The_owner_of_the_recipe_can_make_a_new_link_and_turn_sharing_off()
    {
        var blocked = ShareToken.New();
        using var api = Api((Setting, ShareToken.Hash(blocked)));
        await AddLink(api, blocked);
        Assert.True(await IsShared(api));

        var next = await TurnOn(api);

        await AssertDead(await Open(api, blocked));
        Assert.Equal(HttpStatusCode.OK, (await Open(api, next)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await api.Client.DeleteAsync("/api/recipes/r-1/share")).StatusCode);
        Assert.Empty(api.ShareStore.Lookups);
    }

    [Theory]
    [InlineData("{0}")]
    [InlineData("  {0}\r\n")]
    [InlineData("{1},{0}")]
    [InlineData("{1} ,\t{0} , {1}")]
    public async Task The_list_may_have_spaces_capitals_and_repeats(string format)
    {
        var blocked = ShareToken.New();
        var other = ShareToken.Hash(ShareToken.New());
        foreach (var hash in new[] { ShareToken.Hash(blocked), ShareToken.Hash(blocked).ToUpperInvariant() })
        {
            using var api = Api((Setting, string.Format(null, format, hash, other)));
            await AddLink(api, blocked);

            await AssertDead(await Open(api, blocked));

            Assert.Equal(HttpStatusCode.OK, (await api.Client.PostAsync("/api/recipes/r-1/share", null)).StatusCode);
            var count = format.Contains("{1}", StringComparison.Ordinal) ? 2 : 1;
            Assert.Single(api.Logs.GetSnapshot(), r => r.Message == $"Shared links blocked by Sharing:BlockedLinks: {count}.");
            Assert.DoesNotContain(api.Logs.GetSnapshot(), r => r.Message == Warning);
        }
    }

    public static TheoryData<string> InvalidLists => new()
    {
        ",",
        Hash + ",",
        Hash + ",," + Hash,
        Hash + ";" + Hash,
        Hash + " " + Hash,
        Hash[..63],
        Hash + "0",
        Hash[..63] + "g",
        Hash[..63] + "\uff11",
        Hash[..63] + "\u0661",
        Hash[..32] + "\n" + Hash[32..],
        "\"" + Hash + "\"",
        "share:" + Hash,
        "sha256:" + Hash,
        "*",
        "null",
        "[]",
        Unknown,
        "https://recipes.example/#share=" + Unknown,
        Hash + ",https://recipes.example/#share=" + Unknown,
        Hash + "\r\nforged: log line",
        new string('a', 10_000),
        new string(',', 10_000),
        string.Join(',', Enumerable.Repeat(ShareToken.Hash(Unknown), 101)),
    };

    [Theory]
    [MemberData(nameof(InvalidLists))]
    public async Task One_invalid_entry_pauses_all_sharing_and_the_api_runs_and_logs_no_value(string list)
    {
        using var api = Api((Setting, list));
        var token = await AddLink(api, ShareToken.New());

        Assert.Equal(HttpStatusCode.OK, (await api.Client.GetAsync("/api/health")).StatusCode);
        await AssertDead(await Open(api, token));
        Assert.Equal(HttpStatusCode.Forbidden, (await api.Client.PostAsync("/api/recipes/r-1/share", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await api.Client.DeleteAsync("/api/recipes/r-1/share")).StatusCode);

        var logs = api.Logs.GetSnapshot();
        Assert.Equal(LogLevel.Warning, Assert.Single(logs, r => r.Message == Warning).Level);
        AssertNotLogged(api, Hash[..32], Unknown, "recipes.example", "forged");
    }

    [Theory]
    [InlineData("")]
    [InlineData(" \r\n")]
    [InlineData(null)]
    public async Task An_empty_list_blocks_nothing_and_logs_nothing(string? list)
    {
        using var api = Api((Setting, list));

        Assert.Equal(HttpStatusCode.OK, (await Open(api, await TurnOn(api))).StatusCode);
        Assert.DoesNotContain(api.Logs.GetSnapshot(), r => r.Message.Contains("BlockedLinks", StringComparison.Ordinal));
    }

    /// <summary>As the CORS origins are written. One text does not bind to it, so it would block nothing without a word.</summary>
    [Fact]
    public async Task A_list_in_numbered_parts_pauses_sharing_too()
    {
        using var api = Api((Setting + ":0", Hash));

        await AssertDead(await Open(api, await AddLink(api, Unknown)));

        Assert.Single(api.Logs.GetSnapshot(), r => r.Message == Warning);
        Assert.Equal(HttpStatusCode.Forbidden, (await api.Client.PostAsync("/api/recipes/r-1/share", null)).StatusCode);
    }

    [Fact]
    public void A_list_holds_up_to_100_links()
    {
        static bool IsOn(string list) => new SharingOptions { ReportEmail = ReportEmail, BlockedLinks = list }.IsOn(out _);

        Assert.Equal(6_499, Hashes(100).Length);
        Assert.True(IsOn(Hashes(100)));
        Assert.False(IsOn(Hashes(101)));
    }

    [Fact]
    public async Task Neither_a_blocked_link_nor_its_hash_reaches_a_log()
    {
        var blocked = ShareToken.New();
        using var api = Api((Setting, ShareToken.Hash(blocked)));
        await AddLink(api, blocked);

        await AssertDead(await Open(api, blocked));

        Assert.NotEmpty(api.Logs.GetSnapshot());
        AssertNotLogged(api, blocked, ShareToken.Hash(blocked));
    }

    private static void AssertNotLogged(TestApi api, params string[] values)
    {
        foreach (var record in api.Logs.GetSnapshot())
        {
            var text = record.Message + record.Exception + string.Join('|', record.StructuredState ?? []);
            Assert.All(values, v => Assert.DoesNotContain(v, text, StringComparison.OrdinalIgnoreCase));
        }
    }
}
