using RecipeVault.Domain.Recipes;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>Ported from api/test/input.test.js: link fields must be absolute http(s) URLs; new ones https.</summary>
public sealed class RecipeLinkTests
{
    [Theory]
    [InlineData(" https://example.com/a b.png ", "https://example.com/a%20b.png")]
    [InlineData("https://Example.com", "https://example.com/")]
    public void Https_urls_are_accepted_and_normalized(string input, string expected)
    {
        Assert.True(RecipeLink.TryNormalize(input, "imageUrl", null, out var normalized, out var error));
        Assert.Null(error);
        Assert.Equal(expected, normalized);
    }

    // Was [InlineData("http://example.com/", "http://example.com/")] in the accepted cases above;
    // the owner made links https-only (2026-12-21).
    [Fact]
    public void A_new_http_url_is_refused()
    {
        Assert.False(RecipeLink.TryNormalize("http://example.com/", "imageUrl", null, out _, out var error));
        Assert.Equal("imageUrl must be an https URL.", error);
    }

    [Theory]
    [InlineData("http://example.com/old.png")]
    [InlineData(" http://Example.com/old.png ")]
    public void A_stored_http_url_resent_unchanged_is_kept(string input)
    {
        Assert.True(RecipeLink.TryNormalize(input, "imageUrl", "http://example.com/old.png", out var normalized, out var error));
        Assert.Null(error);
        Assert.Equal("http://example.com/old.png", normalized);
    }

    [Fact]
    public void A_stored_http_url_kept_as_typed_still_matches_when_resent()
    {
        Assert.True(RecipeLink.TryNormalize("http://Example.com", "sourceUrl", "http://Example.com", out _, out var error));
        Assert.Null(error);
    }

    [Theory]
    [InlineData("http://example.com/other.png")]
    [InlineData("http://example.com/old.png?x=1")]
    public void Changing_a_stored_http_url_to_another_http_url_is_refused(string input)
    {
        Assert.False(RecipeLink.TryNormalize(input, "imageUrl", "http://example.com/old.png", out _, out var error));
        Assert.Equal("imageUrl must be an https URL.", error);
    }

    [Fact]
    public void An_http_url_cannot_replace_a_stored_https_url()
    {
        Assert.False(RecipeLink.TryNormalize("http://example.com/a.png", "imageUrl", "https://example.com/a.png", out _, out var error));
        Assert.Equal("imageUrl must be an https URL.", error);
    }

    [Fact]
    public void A_stored_http_url_can_be_upgraded_to_https()
    {
        Assert.True(RecipeLink.TryNormalize("https://example.com/old.png", "imageUrl", "http://example.com/old.png", out var normalized, out _));
        Assert.Equal("https://example.com/old.png", normalized);
    }

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("data:image/png;base64,AAAA")]
    [InlineData("ftp://example.com/x")]
    [InlineData("/relative.png")]
    [InlineData("not a url")]
    [InlineData("file:///etc/passwd")]
    public void Other_schemes_and_relative_urls_are_refused(string input)
    {
        Assert.False(RecipeLink.TryNormalize(input, "imageUrl", null, out _, out var error));
        Assert.Equal("imageUrl must be an http(s) URL.", error);
    }

    [Fact]
    public void Over_long_urls_are_refused()
    {
        var tooLong = "https://example.com/" + new string('a', 2048);
        Assert.False(RecipeLink.TryNormalize(tooLong, "sourceUrl", null, out _, out var error));
        Assert.Equal("sourceUrl must be at most 2048 characters.", error);
    }

    [Fact]
    public void A_url_of_exactly_the_limit_is_accepted()
    {
        var url = "https://example.com/" + new string('a', 2048 - "https://example.com/".Length);
        Assert.Equal(2048, url.Length);
        Assert.True(RecipeLink.TryNormalize(url, "sourceUrl", null, out _, out _));
    }

    /// <summary>Within the limit as sent; percent-encoded, as it would be stored, 9 characters for each 1.</summary>
    private static readonly string ExpandsPastTheLimit = "https://example.com/" + new string('\u6599', 300);

    private static readonly string StoredExpanded =
        "https://example.com/" + string.Concat(Enumerable.Repeat("%E6%96%99", 300));

    [Theory]
    [InlineData(null)]
    [InlineData("https://example.com/other")]
    public void A_url_that_encoding_expands_past_the_limit_is_refused(string? existing)
    {
        Assert.True(ExpandsPastTheLimit.Length < RecipeRules.MaxUrlLength);
        Assert.False(RecipeLink.TryNormalize(ExpandsPastTheLimit, "sourceUrl", existing, out _, out var error));
        Assert.Equal("sourceUrl must be at most 2048 characters.", error);
    }

    [Fact]
    public void A_url_whose_stored_form_is_exactly_the_limit_is_accepted_and_one_more_is_refused()
    {
        // 9 characters stored for the one encoded, the rest one each.
        var start = "https://example.com/\u6599";
        var atLimit = start + new string('a', 2048 - "https://example.com/".Length - 9);

        Assert.True(RecipeLink.TryNormalize(atLimit, "sourceUrl", null, out var normalized, out _));
        Assert.Equal(2048, normalized!.Length);
        Assert.False(RecipeLink.TryNormalize(atLimit + "a", "sourceUrl", null, out _, out _));
    }

    [Fact]
    public void An_over_long_stored_url_resent_unchanged_is_kept()
    {
        Assert.True(StoredExpanded.Length > RecipeRules.MaxUrlLength);
        Assert.True(RecipeLink.TryNormalize(StoredExpanded, "sourceUrl", StoredExpanded, out var normalized, out var error));
        Assert.Null(error);
        Assert.Equal(StoredExpanded, normalized);
    }

    [Fact]
    public void A_stored_url_kept_as_typed_is_not_expanded_past_the_limit_when_resent()
    {
        Assert.True(RecipeLink.TryNormalize(ExpandsPastTheLimit, "sourceUrl", ExpandsPastTheLimit, out var normalized, out _));
        Assert.Equal(ExpandsPastTheLimit, normalized);
    }

    [Fact]
    public void An_over_long_stored_url_cannot_be_changed_to_another_over_long_one()
    {
        Assert.False(RecipeLink.TryNormalize(StoredExpanded + "a", "sourceUrl", StoredExpanded, out _, out var error));
        Assert.Equal("sourceUrl must be at most 2048 characters.", error);
    }

    [Fact]
    public void Being_stored_already_does_not_let_another_scheme_through()
    {
        Assert.False(RecipeLink.TryNormalize("javascript:alert(1)", "sourceUrl", "javascript:alert(1)", out _, out var error));
        Assert.Equal("sourceUrl must be an http(s) URL.", error);
    }

    [Fact]
    public void A_blank_value_clears_the_field()
    {
        Assert.True(RecipeLink.TryNormalize("  ", "imageUrl", "https://example.com/old.png", out var normalized, out _));
        Assert.Null(normalized);
    }

    [Fact]
    public void A_missing_value_keeps_the_existing_one()
    {
        Assert.True(RecipeLink.TryNormalize(null, "imageUrl", "https://example.com/old.png", out var normalized, out _));
        Assert.Equal("https://example.com/old.png", normalized);
    }
}
