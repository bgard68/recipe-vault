using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The text length and count limits (<see cref="RecipeRules"/>): a field at its limit is accepted,
/// one character (or entry) over is refused with a message naming the field and the limit, and
/// an update is never refused for a stored field it did not send.
/// </summary>
public sealed class RecipeTextLimitsTests
{
    private static readonly DateTimeOffset Now = new(2026, 1, 2, 3, 4, 5, TimeSpan.Zero);
    private static int _ids;

    private static RecipeBuildResult Build(RecipeInput input, Recipe? existing = null) =>
        RecipeBuilder.Build(input, "u", existing, () => $"id-{Interlocked.Increment(ref _ids)}", Now);

    private static string Text(int length) => new('a', length);

    private static IngredientInput Ingredient(string? id = null, string amount = "1", string unit = "g", string item = "salt") =>
        new(id, amount, unit, item);

    public static TheoryData<string, Func<int, RecipeInput>, int, string> Limits() => new()
    {
        { "title", n => new RecipeInput(Title: Text(n)), RecipeRules.MaxTitleLength, "title must be at most 200 characters." },
        { "description", n => new RecipeInput(Title: "T", Description: Text(n)), RecipeRules.MaxDescriptionLength, "description must be at most 2000 characters." },
        { "notes", n => new RecipeInput(Title: "T", Notes: Text(n)), RecipeRules.MaxNotesLength, "notes must be at most 102400 characters." },
        { "tag", n => new RecipeInput(Title: "T", Tags: ["ok", Text(n)]), RecipeRules.MaxTagLength, "Each tag must be at most 50 characters." },
        { "step", n => new RecipeInput(Title: "T", Steps: ["Stir.", Text(n)]), RecipeRules.MaxStepLength, "Each step must be at most 2000 characters." },
        {
            "step count",
            n => new RecipeInput(Title: "T", Steps: Enumerable.Range(1, n).Select(i => $"Step {i}").ToList()),
            RecipeRules.MaxSteps,
            "A recipe can have at most 100 steps."
        },
        {
            "ingredient count",
            n => new RecipeInput(Title: "T", Ingredients: Enumerable.Range(1, n).Select(i => Ingredient(item: $"item {i}")).ToList()),
            RecipeRules.MaxIngredients,
            "A recipe can have at most 200 ingredients."
        },
        { "ingredient id", n => new RecipeInput(Title: "T", Ingredients: [Ingredient(), Ingredient(id: Text(n))]), RecipeRules.MaxIngredientFieldLength, "Ingredient 2 id must be at most 300 characters." },
        { "ingredient amount", n => new RecipeInput(Title: "T", Ingredients: [Ingredient(amount: Text(n))]), RecipeRules.MaxIngredientFieldLength, "Ingredient 1 amount must be at most 300 characters." },
        { "ingredient unit", n => new RecipeInput(Title: "T", Ingredients: [Ingredient(unit: Text(n))]), RecipeRules.MaxIngredientFieldLength, "Ingredient 1 unit must be at most 300 characters." },
        { "ingredient item", n => new RecipeInput(Title: "T", Ingredients: [Ingredient(item: Text(n))]), RecipeRules.MaxIngredientFieldLength, "Ingredient 1 item must be at most 300 characters." },
    };

    [Theory]
    [MemberData(nameof(Limits))]
    public void A_field_at_its_limit_is_accepted(string field, Func<int, RecipeInput> input, int limit, string message)
    {
        var result = Build(input(limit));

        Assert.True(result.IsValid, $"{field} at {limit}: {result.Error} (would be refused with '{message}')");
    }

    [Theory]
    [MemberData(nameof(Limits))]
    public void A_field_one_over_its_limit_is_refused_naming_the_field_and_limit(string field, Func<int, RecipeInput> input, int limit, string message)
    {
        var result = Build(input(limit + 1));

        Assert.False(result.IsValid, field);
        Assert.Equal(message, result.Error);
    }

    [Fact]
    public void The_limits_are_the_agreed_values()
    {
        Assert.Equal(
            (200, 2000, 102_400, 50, 2000, 100, 200, 300),
            (RecipeRules.MaxTitleLength, RecipeRules.MaxDescriptionLength, RecipeRules.MaxNotesLength, RecipeRules.MaxTagLength,
                RecipeRules.MaxStepLength, RecipeRules.MaxSteps, RecipeRules.MaxIngredients, RecipeRules.MaxIngredientFieldLength));
    }

    [Fact]
    public void Lengths_are_counted_after_trimming_and_blank_entries_do_not_count()
    {
        var input = new RecipeInput(
            Title: "  " + Text(RecipeRules.MaxTitleLength) + "  ",
            Steps: [.. Enumerable.Range(1, RecipeRules.MaxSteps).Select(i => $"Step {i}"), "   ", ""],
            Ingredients: [.. Enumerable.Range(1, RecipeRules.MaxIngredients).Select(i => Ingredient(item: $"item {i}")), Ingredient(item: " ")]);

        var result = Build(input);

        Assert.True(result.IsValid, result.Error);
        Assert.Equal(RecipeRules.MaxSteps, result.Recipe!.Steps.Count);
        Assert.Equal(RecipeRules.MaxIngredients, result.Recipe.Ingredients.Count);
    }

    [Fact]
    public void An_update_is_not_refused_for_a_stored_field_it_did_not_send()
    {
        var stored = InMemoryRecipeRepository.Sample("u", "r-1") with { Notes = Text(RecipeRules.MaxNotesLength + 10) };

        var result = Build(new RecipeInput(Title: "Renamed"), stored);

        Assert.True(result.IsValid, result.Error);
        Assert.Equal(stored.Notes, result.Recipe!.Notes);
    }

    [Fact]
    public void An_update_that_sends_a_field_over_its_limit_is_refused()
    {
        var stored = InMemoryRecipeRepository.Sample("u", "r-1");

        var result = Build(new RecipeInput(Description: Text(RecipeRules.MaxDescriptionLength + 1)), stored);

        Assert.Equal("description must be at most 2000 characters.", result.Error);
    }

    [Fact]
    public void Every_sample_recipe_is_inside_the_limits()
    {
        foreach (var sample in new Infrastructure.Samples.SampleRecipeCatalog().ForUser("u"))
        {
            var input = new RecipeInput(
                Title: sample.Title,
                Description: sample.Description,
                Tags: sample.Tags,
                Ingredients: sample.Ingredients.Select(i => new IngredientInput(i.Id, i.Amount, i.Unit, i.Item)).ToList(),
                Steps: sample.Steps,
                Notes: sample.Notes);

            Assert.Null(RecipeTextLimits.FirstViolation(input, sample));
        }
    }
}
