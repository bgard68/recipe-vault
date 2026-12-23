using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The rules of the list's <c>q</c>, one test per rule. It reads #tags as the web app's search box
/// does (parseSearch in src/utils/recipeFilters.ts); unlike the app, the rest is one phrase.
/// </summary>
public sealed class RecipeSearchTests
{
    private static readonly Recipe Vegan = Make("vegan", tags: ["vegan", "quick"]);
    private static readonly Recipe Vegetarian = Make("vegetarian", tags: ["vegetarian"]);
    private static readonly Recipe HashTagged = Make("hash", tags: ["#vegan"]);
    private static readonly Recipe TwoWords = Make("two-words", tags: ["weeknight dinner"]);
    private static readonly Recipe CSharp = Make("csharp", title: "C# Cookies", tags: []);

    private static readonly Recipe[] All = [Vegan, Vegetarian, HashTagged, TwoWords, CSharp];

    [Fact]
    public void A_hash_word_keeps_recipes_with_that_exact_tag_not_a_prefix()
    {
        Assert.Equal(["hash", "vegan"], Ids("#vegan"));
        Assert.Empty(Ids("#veg"));
    }

    [Fact]
    public void A_tag_filter_is_case_insensitive()
    {
        Assert.Equal(["hash", "vegan"], Ids("#VEGAN"));
    }

    [Fact]
    public void One_leading_hash_on_a_stored_tag_is_ignored()
    {
        Assert.Contains("hash", Ids("#vegan"));

        // Only one: "##vegan" asks for the tag "#vegan", which a stored "#vegan" (read as "vegan") is not.
        Assert.Equal(["#vegan"], RecipeSearch.Parse("##vegan").Tags);
        Assert.Empty(Ids("##vegan"));
    }

    [Fact]
    public void A_bare_hash_is_ignored()
    {
        Assert.True(RecipeSearch.Parse("#").IsEmpty);
        Assert.Equal(All.Select(r => r.Id).Order(), Ids("  #  "));
    }

    [Fact]
    public void A_hash_inside_a_word_is_ordinary_text()
    {
        var search = RecipeSearch.Parse("c#");

        Assert.Empty(search.Tags);
        Assert.Equal("c#", search.Text);
        Assert.Equal(["csharp"], Ids("c#"));
    }

    [Fact]
    public void Several_tag_filters_must_all_match()
    {
        Assert.Equal(["vegan"], Ids("#vegan #quick"));
        Assert.Empty(Ids("#vegan #vegetarian"));
    }

    [Fact]
    public void The_text_left_after_the_tags_is_one_phrase_and_must_match_too()
    {
        var search = RecipeSearch.Parse("  #vegan  Toast vegan  ");

        Assert.Equal(["vegan"], search.Tags);
        Assert.Equal("toast vegan", search.Text);

        // "toast vegan" is the title of the recipe whose id is vegan; the hash one is "Toast hash".
        Assert.Equal(["vegan"], Ids("#vegan Toast vegan"));
        Assert.Empty(Ids("vegan toast"));
    }

    [Fact]
    public void A_search_without_a_hash_matches_as_before()
    {
        Assert.Equal(["hash", "vegan", "vegetarian"], Ids("VEG"));
        Assert.Equal(["two-words"], Ids("night din"));
    }

    [Fact]
    public void A_quoted_tag_after_a_hash_matches_a_tag_with_a_space()
    {
        var search = RecipeSearch.Parse("#\"Weeknight Dinner\"");
        Assert.Equal(["weeknight dinner"], search.Tags);
        Assert.Equal("", search.Text);

        Assert.Equal(["two-words"], Ids("#\"weeknight dinner\""));
        Assert.Equal(["two-words"], Ids("#\" weeknight dinner \""));
        Assert.Empty(Ids("#\"weeknight\""));
    }

    [Fact]
    public void A_quoted_tag_combines_with_other_tags_and_text()
    {
        var search = RecipeSearch.Parse("toast #\"weeknight dinner\" #quick");

        Assert.Equal(["weeknight dinner", "quick"], search.Tags);
        Assert.Equal("toast", search.Text);
        Assert.Empty(Ids("toast #\"weeknight dinner\" #quick"));
        Assert.Equal(["two-words"], Ids("toast #\"weeknight dinner\""));
    }

    [Fact]
    public void An_empty_quoted_tag_is_ignored_and_an_unclosed_quote_takes_the_rest_as_the_tag()
    {
        Assert.True(RecipeSearch.Parse("#\"\"").IsEmpty);
        Assert.True(RecipeSearch.Parse("#\"").IsEmpty);

        // As in the web app's parseSearch: an unclosed quote runs to the end of the search.
        var unclosed = RecipeSearch.Parse("toast #\"weeknight dinner ");
        Assert.Equal(["weeknight dinner"], unclosed.Tags);
        Assert.Equal("toast", unclosed.Text);
    }

    [Fact]
    public void Null_empty_and_whitespace_searches_match_everything()
    {
        Assert.True(RecipeSearch.Parse(null).IsEmpty);
        Assert.True(RecipeSearch.Parse("").IsEmpty);
        Assert.True(RecipeSearch.Parse("   ").IsEmpty);
        Assert.True(RecipeSearch.Parse("   ").Matches(Vegan));
    }

    private static string[] Ids(string search)
    {
        var parsed = RecipeSearch.Parse(search);
        return All.Where(parsed.Matches).Select(r => r.Id).Order(StringComparer.Ordinal).ToArray();
    }

    private static Recipe Make(string id, string? title = null, IReadOnlyList<string>? tags = null) =>
        InMemoryRecipeRepository.Sample("u", id, title ?? "Toast " + id) with { Tags = tags ?? [] };
}
