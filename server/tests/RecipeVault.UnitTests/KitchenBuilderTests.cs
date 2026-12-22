using RecipeVault.Domain.Kitchen;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>The rules of the meal plan and the shopping list, each limit at its edge and just past it.</summary>
public sealed class KitchenBuilderTests
{
    private static readonly MealPlanEntryInput Entry = new("e-1", "2026-12-24", "seed-1", "Soup", 4);
    private static readonly ShoppingItemInput Item = new("i-1", "2", "cups", "flour", false, ["Bread"]);

    private static string? PlanError(params MealPlanEntryInput[] entries) => MealPlanBuilder.Build(entries).Error;

    private static string? ListError(params ShoppingItemInput[] items) => ShoppingListBuilder.Build(items).Error;

    private static string Text(int length) => new('x', length);

    [Fact]
    public void Empty_documents_are_valid()
    {
        Assert.Empty(MealPlanBuilder.Build([]).Document!.Entries);
        Assert.Empty(ShoppingListBuilder.Build([]).Document!.Items);
    }

    [Fact]
    public void Text_is_trimmed_as_a_recipes_is_and_the_order_is_kept()
    {
        var plan = MealPlanBuilder.Build([Entry with { Title = "  Soup\t" }, Entry with { Id = "a" }]).Document!;
        var list = ShoppingListBuilder.Build(
            [new ShoppingItemInput("i-1", " 2 ", " cups ", "\n flour ", true, ["  Bread "])]).Document!;

        Assert.Equal([new MealPlanEntry("e-1", "2026-12-24", "seed-1", "Soup", 4), new("a", "2026-12-24", "seed-1", "Soup", 4)], plan.Entries);
        var item = Assert.Single(list.Items);
        Assert.Equal(("2", "cups", "flour", true), (item.Amount, item.Unit, item.Item, item.Checked));
        Assert.Equal(["Bread"], item.Sources);
    }

    [Fact]
    public void A_plan_holds_200_entries_and_a_list_300_items()
    {
        var entries = Enumerable.Range(0, 201).Select(i => Entry with { Id = $"e-{i}" }).ToArray();
        var items = Enumerable.Range(0, 301).Select(i => Item with { Id = $"i-{i}" }).ToArray();

        Assert.Null(PlanError(entries[..200]));
        Assert.Equal("A meal plan can have at most 200 entries.", PlanError(entries));
        Assert.Null(ListError(items[..300]));
        Assert.Equal("A shopping list can have at most 300 items.", ListError(items));
    }

    [Theory]
    [InlineData("a", true)]
    [InlineData("AZaz09_-", true)]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData(" a", false)]
    [InlineData("a/b", false)]
    [InlineData("a\r\nb", false)]
    [InlineData("é", false)]
    [InlineData("٣", false)]
    public void An_id_is_only_ascii_letters_digits_hyphens_and_underscores(string? id, bool valid)
    {
        const string rule = "must be 1 to 100 letters, digits, hyphens or underscores.";

        Assert.Equal(valid ? null : $"Entry 1 id {rule}", PlanError(Entry with { Id = id }));
        Assert.Equal(valid ? null : $"Entry 1 recipeId {rule}", PlanError(Entry with { RecipeId = id }));
        Assert.Equal(valid ? null : $"Item 1 id {rule}", ListError(Item with { Id = id }));
    }

    [Fact]
    public void An_id_has_at_most_100_characters_and_is_used_once()
    {
        Assert.Null(PlanError(Entry with { Id = Text(100), RecipeId = Text(100) }));
        Assert.NotNull(PlanError(Entry with { Id = Text(101) }));
        Assert.NotNull(PlanError(Entry with { RecipeId = Text(101) }));
        Assert.Null(ListError(Item with { Id = Text(100) }));
        Assert.NotNull(ListError(Item with { Id = Text(101) }));

        Assert.Equal("Entry 2 id is used more than once.", PlanError(Entry, Entry));
        Assert.Equal("Item 2 id is used more than once.", ListError(Item, Item));

        // Ids are case-sensitive, and one recipe can be planned twice.
        Assert.Null(PlanError(Entry with { Id = "a" }, Entry with { Id = "A" }));
    }

    [Theory]
    [InlineData("2028-02-29", true)]
    [InlineData("0001-01-01", true)]
    [InlineData("9999-12-31", true)]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData("2026-02-29", false)]
    [InlineData("2026-13-01", false)]
    [InlineData("0000-01-01", false)]
    [InlineData("2026-1-1", false)]
    [InlineData("24-12-2026", false)]
    [InlineData("2026/12/24", false)]
    [InlineData(" 2026-12-24", false)]
    [InlineData("2026-12-24\0", false)]
    [InlineData("2026-12-24T00:00:00Z", false)]
    [InlineData("٢٠٢٦-١٢-٢٤", false)]
    public void A_date_is_a_real_calendar_day(string? date, bool valid) =>
        Assert.Equal(
            valid ? null : "Entry 1 date must be a real day written as YYYY-MM-DD.",
            PlanError(Entry with { Date = date }));

    [Theory]
    [InlineData(1.0, true)]
    [InlineData(100.0, true)]
    [InlineData(null, false)]
    [InlineData(0.0, false)]
    [InlineData(-1.0, false)]
    [InlineData(101.0, false)]
    [InlineData(2.5, false)]
    [InlineData(double.NaN, false)]
    [InlineData(double.PositiveInfinity, false)]
    public void Servings_are_a_whole_number_in_a_recipes_own_range(double? servings, bool valid) =>
        Assert.Equal(
            valid ? null : "Entry 1 servings must be a whole number from 1 to 100.",
            PlanError(Entry with { Servings = servings }));

    [Fact]
    public void Text_limits_hold_at_the_edge_after_trimming_and_fail_one_past_it()
    {
        Assert.Null(PlanError(Entry with { Title = $" {Text(200)} " }));
        Assert.Equal("Entry 1 title must be at most 200 characters.", PlanError(Entry with { Title = Text(201) }));

        Assert.Null(ListError(Item with { Amount = Text(300), Unit = Text(300), Item = $" {Text(300)} ", Sources = [Text(200)] }));
        Assert.Equal("Item 1 amount must be at most 300 characters.", ListError(Item with { Amount = Text(301) }));
        Assert.Equal("Item 1 unit must be at most 300 characters.", ListError(Item with { Unit = Text(301) }));
        Assert.Equal("Item 1 item must be at most 300 characters.", ListError(Item with { Item = Text(301) }));
        Assert.Equal("Item 1 source 2 must be at most 200 characters.", ListError(Item with { Sources = ["a", Text(201)] }));
    }

    [Fact]
    public void An_item_needs_a_name_but_not_an_amount_a_unit_or_a_source()
    {
        Assert.Null(ListError(Item with { Amount = "", Unit = "", Sources = [] }));
        Assert.Equal("Item 1 item must not be blank.", ListError(Item with { Item = "" }));
        Assert.Equal("Item 1 item must not be blank.", ListError(Item with { Item = " \t\r\n " }));
    }

    [Fact]
    public void An_item_has_at_most_10_sources()
    {
        var sources = Enumerable.Repeat("Bread", 11).ToArray();

        Assert.Null(ListError(Item with { Sources = sources[..10] }));
        Assert.Equal("Item 1 can have at most 10 sources.", ListError(Item with { Sources = sources }));
    }

    [Fact]
    public void A_missing_field_is_refused_not_filled_in()
    {
        Assert.Equal("Entry 1 title must be text.", PlanError(Entry with { Title = null }));
        Assert.Equal("Item 1 amount must be text.", ListError(Item with { Amount = null }));
        Assert.Equal("Item 1 unit must be text.", ListError(Item with { Unit = null }));
        Assert.Equal("Item 1 item must be text.", ListError(Item with { Item = null }));
        Assert.Equal("Item 1 checked must be true or false.", ListError(Item with { Checked = null }));
        Assert.Equal("Item 1 sources must be a list.", ListError(Item with { Sources = null }));
        Assert.Equal("Item 1 source 1 must be text.", ListError(Item with { Sources = [null] }));
    }
}
