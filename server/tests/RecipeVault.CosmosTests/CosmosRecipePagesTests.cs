using System.Text.RegularExpressions;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using Xunit;
using Xunit.Abstractions;

namespace RecipeVault.CosmosTests;

/// <summary>
/// What <see cref="CosmosRecipePages"/> relies on from Cosmos DB's continuation tokens, measured on
/// the emulator: how long the tokens it hands out are, and how Cosmos DB answers tokens it did not
/// issue. The paging behaviour itself is in <see cref="CosmosPagingAndErasureContractTests"/>.
/// </summary>
[Collection(CosmosEmulatorCollection.Name)]
[Trait("Category", "CosmosEmulator")]
public sealed class CosmosRecipePagesTests(CosmosEmulatorFixture fixture, ITestOutputHelper output)
{
    private const string ListQuery =
        "SELECT * FROM c WHERE c.userId = @userId AND NOT IS_DEFINED(c.docType) ORDER BY c.updatedAt DESC";

    private readonly CosmosRecipePages _pages = new(fixture.Container);

    /// <summary>Sixty recipes, 20 per batch, a second apart so the order is fixed.</summary>
    private async Task<string> UserWithSixtyRecipesAsync()
    {
        var user = TestRecipes.NewUserId("tokens");
        var repository = fixture.Repository();
        foreach (var batch in Enumerable.Range(0, 60).Chunk(20))
        {
            var recipes = batch
                .Select(i => TestRecipes.Make(user, $"r-{i:000}", updatedAt: $"2025-01-01T00:{i / 60:00}:{i % 60:00}.000Z"))
                .ToList();
            await repository.AddRangeAsync(user, recipes, CancellationToken.None);
        }

        return user;
    }

    /// <summary>Every store token of a walk over the list.</summary>
    private async Task<List<string>> StoreTokensAsync(string user, RecipeQuery query, int limit)
    {
        var tokens = new List<string>();
        string? token = null;
        do
        {
            var page = await _pages.ReadPageAsync(user, query, limit, token, CancellationToken.None);
            token = page!.NextToken;
            if (token is not null)
            {
                tokens.Add(token);
            }
        }
        while (token is not null && tokens.Count < 100);

        return tokens;
    }

    [Fact]
    public async Task Handed_out_tokens_stay_well_under_the_client_token_cap()
    {
        var user = await UserWithSixtyRecipesAsync();
        var query = new RecipeQuery(Search: "toast");

        var tokens = (await StoreTokensAsync(user, RecipeQuery.None, 7))
            .Concat(await StoreTokensAsync(user, RecipeQuery.None, 1))
            .Concat(await StoreTokensAsync(user, query, 3))
            .ToList();
        var wrapped = tokens.Select(t => RecipePageToken.Wrap(t, user, query)).ToList();

        var longestStore = tokens.Max(t => t.Length);
        var longestWrapped = wrapped.Max(t => t.Length);
        output.WriteLine($"{tokens.Count} tokens; longest store token {longestStore} characters, wrapped {longestWrapped} (cap {RecipePageToken.MaxLength}).");

        // Most of them carry the SDK's own token, not only an offset into the first chunk.
        Assert.Contains(tokens, t => t.Split('.', 3)[2].Length > 0);

        // RecipePageToken.MaxLength's comment rests on this: a quarter of the cap at most.
        Assert.True(longestWrapped <= RecipePageToken.MaxLength / 4, $"The longest wrapped token is {longestWrapped} characters.");
    }

    /// <summary>
    /// Each shape of token Cosmos DB refuses, with the 400 sub-status it was seen to answer
    /// (CosmosRecipePages.IsRefusedToken maps exactly these): 20007 when the SDK cannot parse the
    /// token, 0 when the service refuses what the SDK passed on. The page reader answers null (a
    /// 400 to the client) for each.
    /// </summary>
    [Theory]
    [InlineData("not-a-continuation-token", "20007")]
    [InlineData("{\"broken\":", "20007")]
    [InlineData("eyJhIjoxfQ==", "20007")] // base64 of junk JSON
    [InlineData("99999999999999999999999999999", "20007")]
    [InlineData("123", "20007")]
    [InlineData("true", "20007")]
    [InlineData("null", "20007")]
    [InlineData("\"str\"", "20007")]
    [InlineData("[]", "20007")]
    [InlineData("{}", "20007")]
    [InlineData("[1]", "20007")]
    [InlineData("[{\"a\":1}]", "20007")]
    [InlineData("[{\"token\":\"+RID:~abc#RT:1\"}]", "20007")] // no range
    [InlineData("[{\"token\":\"+RID:~abc#RT:1\",\"range\":5}]", "20007")]
    [InlineData("[{\"token\":\"+RID:~abc#RT:1\",\"range\":{\"min\":5,\"max\":\"FF\"}}]", "20007")]
    [InlineData("[{\"compositeToken\":{\"token\":\"x\"},\"orderByItems\":[{\"item\":5}],\"skipCount\":999999999999}]", "20007")]
    [InlineData("[{\"token\":\"junk\",\"range\":{\"min\":\"\",\"max\":\"FF\"}}]", "0")]
    [InlineData("[{\"token\":\"+RID:~junk#RT:1#TRC:1#ISV:2#IEO:65599#QCF:8\",\"range\":{\"min\":\"\",\"max\":\"FF\"}}]", "0")]
    public async Task A_token_cosmos_db_refuses_is_a_null_page_with_the_expected_sub_status(string cosmosToken, string subStatus)
    {
        // One recipe is enough: the token is refused before any document is read.
        var user = TestRecipes.NewUserId("refused");
        await fixture.Repository().UpsertAsync(TestRecipes.Make(user, "r-1"), CancellationToken.None);

        Assert.Equal(("400", subStatus), await RawAnswerAsync(user, cosmosToken));
        Assert.Null(await _pages.ReadPageAsync(user, RecipeQuery.None, 7, "7.0." + cosmosToken, CancellationToken.None));
    }

    [Fact]
    public async Task Tampered_real_tokens_overlong_tokens_and_deep_nesting_are_refused_by_the_service()
    {
        var user = await UserWithSixtyRecipesAsync();
        var real = (await StoreTokensAsync(user, RecipeQuery.None, 7))[0].Split('.', 3)[2];
        var inner = Regex.Match(real, "\"token\":\"([^\"]*)\"").Groups[1].Value;
        Assert.StartsWith("+RID:", inner, StringComparison.Ordinal);

        string[] refused =
        [
            real.Replace(inner, Regex.Replace(inner, "RID:~[^#]*", "RID:~AAAAAAAAAAAGAAAAAAAAAA=="), StringComparison.Ordinal),
            real.Replace(inner, Regex.Replace(inner, "#TRC:", "#TRC:99999999999"), StringComparison.Ordinal),
            real.Replace(inner, Regex.Replace(inner, "#RT:\\d+", "#RT:999999999999999"), StringComparison.Ordinal),
            real.Replace(inner, new string('A', 1500), StringComparison.Ordinal),
            new string('[', 700) + new string(']', 700),
        ];

        foreach (var token in refused)
        {
            Assert.Equal(("400", "0"), await RawAnswerAsync(user, token));
            Assert.Null(await _pages.ReadPageAsync(user, RecipeQuery.None, 7, "7.0." + token, CancellationToken.None));
        }

        // The real token itself is read.
        Assert.Equal(("200", "0"), await RawAnswerAsync(user, real));
    }

    /// <summary>The status and sub-status Cosmos DB answers the list's query with <paramref name="cosmosToken"/>.</summary>
    private async Task<(string Status, string? SubStatus)> RawAnswerAsync(string user, string cosmosToken)
    {
        var query = new QueryDefinition(ListQuery).WithParameter("@userId", user);
        using var iterator = fixture.Container.GetItemQueryStreamIterator(
            query,
            cosmosToken,
            new QueryRequestOptions { PartitionKey = new PartitionKey(user), MaxItemCount = 7, ResponseContinuationTokenLimitInKb = 1 });
        using var response = await iterator.ReadNextAsync();
        return (((int)response.StatusCode).ToString(System.Globalization.CultureInfo.InvariantCulture), response.Headers["x-ms-substatus"]);
    }
}
