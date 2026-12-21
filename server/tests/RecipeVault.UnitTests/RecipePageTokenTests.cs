using RecipeVault.Application.Recipes;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The client-facing continuation token: it round-trips the store's token only for the user and
/// filters it was issued for, and refuses anything else -- malformed, oversized, tampered, or
/// from another user or another search.
/// </summary>
public sealed class RecipePageTokenTests
{
    private static readonly RecipeQuery Dinner = new(Search: "  Soup ", Category: "Dinner", FavoritesOnly: true);

    [Theory]
    [InlineData("12")]
    [InlineData("50.3.[{\"token\":\"+RID:~abc==#RT:1\",\"range\":{\"min\":\"\",\"max\":\"FF\"}}]")]
    [InlineData("ünïcödé ✓")]
    public void A_wrapped_token_unwraps_to_the_same_store_token_for_the_same_user_and_filters(string storeToken)
    {
        var token = RecipePageToken.Wrap(storeToken, "user-a", Dinner);

        Assert.Matches("^[A-Za-z0-9_.-]+$", token);
        Assert.DoesNotContain("user-a", token, StringComparison.Ordinal);
        Assert.Equal(storeToken, RecipePageToken.Unwrap(token, "user-a", Dinner));
    }

    [Fact]
    public void Equivalent_filters_share_tokens_as_the_list_treats_them_alike()
    {
        var token = RecipePageToken.Wrap("12", "user-a", Dinner);

        Assert.Equal("12", RecipePageToken.Unwrap(token, "user-a", new RecipeQuery(Search: "soup", Category: " Dinner ", FavoritesOnly: true)));
        var all = RecipePageToken.Wrap("12", "user-a", new RecipeQuery(Category: "All"));
        Assert.Equal("12", RecipePageToken.Unwrap(all, "user-a", RecipeQuery.None));
    }

    [Fact]
    public void A_token_is_refused_for_another_user()
    {
        var token = RecipePageToken.Wrap("12", "user-a", RecipeQuery.None);

        Assert.Null(RecipePageToken.Unwrap(token, "user-b", RecipeQuery.None));
    }

    [Fact]
    public void A_token_is_refused_for_other_filters()
    {
        var token = RecipePageToken.Wrap("12", "user-a", Dinner);

        Assert.Null(RecipePageToken.Unwrap(token, "user-a", RecipeQuery.None));
        Assert.Null(RecipePageToken.Unwrap(token, "user-a", Dinner with { FavoritesOnly = false }));
        Assert.Null(RecipePageToken.Unwrap(token, "user-a", Dinner with { Search = "stew" }));
        Assert.Null(RecipePageToken.Unwrap(token, "user-a", Dinner with { Category = "Lunch" }));
    }

    [Theory]
    [InlineData("")]
    [InlineData("p1")]
    [InlineData("p1..")]
    [InlineData("p2.AAAAAAAAAAAAAAAA.MTI")]
    [InlineData("p1.AAAAAAAAAAAAAAAA.MTI.extra")]
    [InlineData("p1.AAAAAAAAAAAAAAAA.M T I")]
    [InlineData("p1.AAAAAAAAAAAAAAAA.MTI=")]
    [InlineData("p1.AAAAAAAAAAAAAAAA.%2F")]
    [InlineData("<script>")]
    public void A_malformed_token_is_refused(string token)
    {
        Assert.Null(RecipePageToken.Unwrap(token, "user-a", RecipeQuery.None));
    }

    [Fact]
    public void A_tampered_payload_or_fingerprint_is_refused_or_reads_only_as_a_store_token()
    {
        var token = RecipePageToken.Wrap("12", "user-a", RecipeQuery.None);
        var parts = token.Split('.');

        // Another fingerprint: refused.
        var otherFingerprint = parts[1][..^1] + (parts[1][^1] == 'A' ? 'B' : 'A');
        Assert.Null(RecipePageToken.Unwrap($"p1.{otherFingerprint}.{parts[2]}", "user-a", RecipeQuery.None));

        // Bytes that are not UTF-8 under the right fingerprint: refused.
        Assert.Null(RecipePageToken.Unwrap($"p1.{parts[1]}._w", "user-a", RecipeQuery.None));
    }

    [Fact]
    public void An_oversized_token_is_refused_before_it_is_read()
    {
        var token = RecipePageToken.Wrap("12", "user-a", RecipeQuery.None);

        Assert.Null(RecipePageToken.Unwrap(token + new string('A', RecipePageToken.MaxLength), "user-a", RecipeQuery.None));
    }
}
