using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The normalization rules of buildRecipe in api/src/functions/recipes.ts: defaults, fallbacks for
/// unknown values, clamped and rounded numbers, cleaned tags, ingredients that need an item, and
/// updates that keep every field not sent.
/// </summary>
public sealed class RecipeBuilderTests
{
    private static readonly DateTimeOffset Now = new(2026, 3, 4, 5, 6, 7, 890, TimeSpan.Zero);
    private int _ids;

    private string NewId() => $"id-{++_ids}";

    private Recipe BuildNew(RecipeInput input)
    {
        var result = RecipeBuilder.Build(input, "user-1", existing: null, NewId, Now);
        Assert.True(result.IsValid, result.Error);
        return result.Recipe;
    }

    [Fact]
    public void A_minimal_input_gets_the_original_defaults()
    {
        var recipe = BuildNew(new RecipeInput(Title: "  Toast  "));

        Assert.Equal("id-1", recipe.Id);
        Assert.Equal("user-1", recipe.UserId);
        Assert.Equal("Toast", recipe.Title);
        Assert.Equal(string.Empty, recipe.Description);
        Assert.Equal("Dinner", recipe.Category);
        Assert.Equal("Medium", recipe.Difficulty);
        Assert.Equal(10, recipe.PrepTime);
        Assert.Equal(20, recipe.CookTime);
        Assert.Equal(4, recipe.Servings);
        Assert.Equal(0, recipe.Rating);
        Assert.False(recipe.Favorite);
        Assert.Empty(recipe.Tags);
        Assert.Empty(recipe.Ingredients);
        Assert.Empty(recipe.Steps);
        Assert.Equal(string.Empty, recipe.Notes);
        Assert.Null(recipe.ImageUrl);
        Assert.Null(recipe.SourceUrl);
        Assert.Equal("2026-03-04T05:06:07.890Z", recipe.CreatedAt);
        Assert.Equal(recipe.CreatedAt, recipe.UpdatedAt);
    }

    [Fact]
    public void Unknown_category_and_difficulty_fall_back_and_matching_is_case_sensitive()
    {
        var recipe = BuildNew(new RecipeInput(Title: "T", Category: "breakfast", Difficulty: "Impossible"));
        Assert.Equal("Dinner", recipe.Category);
        Assert.Equal("Medium", recipe.Difficulty);

        var valid = BuildNew(new RecipeInput(Title: "T", Category: "Dessert", Difficulty: "Hard"));
        Assert.Equal("Dessert", valid.Category);
        Assert.Equal("Hard", valid.Difficulty);
    }

    [Theory]
    [InlineData(-5, 0)]
    [InlineData(99999, 1440)]
    [InlineData(2.5, 3)]
    [InlineData(2.49, 2)]
    [InlineData(-0.5, 0)]
    public void Prep_time_is_rounded_half_up_and_clamped(double sent, int expected) =>
        Assert.Equal(expected, BuildNew(new RecipeInput(Title: "T", PrepTime: sent)).PrepTime);

    [Fact]
    public void Every_number_has_its_own_range()
    {
        var high = BuildNew(new RecipeInput(Title: "T", PrepTime: 1e9, CookTime: 1e9, Servings: 1e9, Rating: 1e9));
        Assert.Equal((1440, 2880, 100, 5), (high.PrepTime, high.CookTime, high.Servings, high.Rating));

        var low = BuildNew(new RecipeInput(Title: "T", PrepTime: -1, CookTime: -1, Servings: -1, Rating: -1));
        Assert.Equal((0, 0, 1, 0), (low.PrepTime, low.CookTime, low.Servings, low.Rating));
    }

    [Theory]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    public void A_non_finite_number_keeps_the_default(double sent) =>
        Assert.Equal(4, BuildNew(new RecipeInput(Title: "T", Servings: sent)).Servings);

    [Fact]
    public void Tags_are_trimmed_lowercased_deduplicated_and_capped_at_twelve()
    {
        var sent = new List<string> { " Quick ", "quick", "", "  ", "VEGAN" };
        sent.AddRange(Enumerable.Range(1, 20).Select(i => $"t{i}"));

        var recipe = BuildNew(new RecipeInput(Title: "T", Tags: sent));

        Assert.Equal(12, recipe.Tags.Count);
        Assert.Equal(["quick", "vegan", "t1", "t2"], recipe.Tags.Take(4));
    }

    [Fact]
    public void Ingredients_need_an_item_and_get_an_id_when_they_have_none()
    {
        var recipe = BuildNew(new RecipeInput(
            Title: "T",
            Ingredients:
            [
                new IngredientInput(" keep ", " 2 ", " cups ", " flour "),
                new IngredientInput("x", "1", "tsp", "   "),
                new IngredientInput(null, null, null, null),
                new IngredientInput("  ", null, null, "salt"),
            ]));

        Assert.Equal(
            [new Ingredient("keep", "2", "cups", "flour"), new Ingredient("id-2", string.Empty, string.Empty, "salt")],
            recipe.Ingredients);
    }

    [Fact]
    public void Steps_are_trimmed_and_blank_ones_dropped()
    {
        var recipe = BuildNew(new RecipeInput(Title: "T", Steps: [" Mix. ", "", "  ", "Bake."]));
        Assert.Equal(["Mix.", "Bake."], recipe.Steps);
    }

    [Fact]
    public void An_update_keeps_every_field_that_was_not_sent()
    {
        var existing = InMemoryRecipeRepository.Sample("user-1", "r-1") with
        {
            ImageUrl = "https://example.com/a.png",
            SourceUrl = "https://example.com/source",
        };

        var result = RecipeBuilder.Build(new RecipeInput(Rating: 1), "user-1", existing, NewId, Now);

        Assert.True(result.IsValid);
        var expected = existing with { Rating = 1, UpdatedAt = "2026-03-04T05:06:07.890Z" };
        Assert.Equal(expected.Tags, result.Recipe.Tags);
        Assert.Equal(expected.Ingredients, result.Recipe.Ingredients);
        Assert.Equal(expected.Steps, result.Recipe.Steps);
        Assert.Equal(
            expected with { Tags = result.Recipe.Tags, Ingredients = result.Recipe.Ingredients, Steps = result.Recipe.Steps },
            result.Recipe);
    }

    [Fact]
    public void An_update_that_blanks_the_title_is_refused()
    {
        var existing = InMemoryRecipeRepository.Sample("user-1", "r-1");
        var result = RecipeBuilder.Build(new RecipeInput(Title: "   "), "user-1", existing, NewId, Now);
        Assert.False(result.IsValid);
        Assert.Equal("Recipe title is required.", result.Error);
    }

    [Fact]
    public void A_bad_link_is_reported_before_a_missing_title()
    {
        var result = RecipeBuilder.Build(new RecipeInput(ImageUrl: "javascript:alert(1)"), "user-1", null, NewId, Now);
        Assert.Equal("imageUrl must be an http(s) URL.", result.Error);
    }

    [Fact]
    public void An_empty_link_clears_the_existing_one()
    {
        var existing = InMemoryRecipeRepository.Sample("user-1", "r-1") with { ImageUrl = "https://example.com/a.png" };
        var result = RecipeBuilder.Build(new RecipeInput(ImageUrl: ""), "user-1", existing, NewId, Now);
        Assert.Null(result.Recipe!.ImageUrl);
    }

    [Fact]
    public void Timestamps_match_javascript_toISOString()
    {
        Assert.Equal("2025-01-12T08:00:00.000Z", IsoTimestamp.Format(new DateTimeOffset(2025, 1, 12, 9, 0, 0, TimeSpan.FromHours(1))));
    }
}
