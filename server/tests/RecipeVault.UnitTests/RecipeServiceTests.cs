using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

public sealed class RecipeServiceTests
{
    private readonly InMemoryRecipeRepository _repository = new();
    private readonly RecipeService _service;

    public RecipeServiceTests() =>
        _service = new RecipeService(_repository, new TestSampleRecipes(), new FakeTimeProvider(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero)));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public async Task Create_requires_a_title_even_when_other_fields_are_also_wrong(string? title)
    {
        var result = await _service.CreateAsync("u", new RecipeInput(Title: title, ImageUrl: "javascript:x"), CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Invalid, result.Status);
        Assert.Equal("Recipe title is required.", result.Error);
        Assert.Empty(_repository.All);
    }

    [Fact]
    public async Task Create_saves_for_the_given_user()
    {
        var result = await _service.CreateAsync("u", new RecipeInput(Title: "Soup"), CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        Assert.Equal("u", result.Value!.UserId);
        Assert.True(Guid.TryParse(result.Value.Id, out _));
        Assert.Equal("2026-01-02T03:04:05.000Z", result.Value.CreatedAt);
        Assert.Single(_repository.All);
    }

    [Fact]
    public async Task Update_of_another_users_recipe_is_not_found()
    {
        _repository.Add(InMemoryRecipeRepository.Sample("owner", "r-1"));

        var result = await _service.UpdateAsync("intruder", "r-1", new RecipeInput(Title: "Mine now"), CancellationToken.None);

        Assert.Equal(RecipeResultStatus.NotFound, result.Status);
        Assert.Equal("Toast", _repository.All.Single().Title);
    }

    [Fact]
    public async Task Import_validates_every_entry_before_saving_any_and_names_the_bad_one()
    {
        var inputs = new List<RecipeInput?>
        {
            new(Title: "Good"),
            new(Title: "Bad", SourceUrl: "data:text/html,hi"),
            new(Title: "Also good"),
        };

        var result = await _service.ImportAsync("u", inputs, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Invalid, result.Status);
        Assert.Equal("Recipe 2: sourceUrl must be an http(s) URL.", result.Error);
        Assert.Empty(_repository.All);
        Assert.Equal(0, _repository.UpsertCount);
    }

    [Fact]
    public async Task Import_refuses_an_http_link_and_names_the_entry()
    {
        var inputs = new List<RecipeInput?>
        {
            new(Title: "Good", ImageUrl: "https://example.com/a.png"),
            new(Title: "Plain http", ImageUrl: "http://example.com/a.png"),
        };

        var result = await _service.ImportAsync("u", inputs, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Invalid, result.Status);
        Assert.Equal("Recipe 2: imageUrl must be an https URL.", result.Error);
        Assert.Empty(_repository.All);
    }

    [Fact]
    public async Task Import_skips_entries_without_a_title_but_counts_them_in_the_entry_number()
    {
        var inputs = new List<RecipeInput?> { null, new(Title: "  "), new(Title: "Bad", ImageUrl: "ftp://x") };

        var result = await _service.ImportAsync("u", inputs, CancellationToken.None);

        Assert.Equal("Recipe 3: imageUrl must be an http(s) URL.", result.Error);
    }

    [Fact]
    public async Task Import_takes_at_most_one_hundred_entries()
    {
        var inputs = Enumerable.Range(1, 150).Select(i => (RecipeInput?)new RecipeInput(Title: $"R{i}")).ToList();

        var result = await _service.ImportAsync("u", inputs, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        Assert.Equal(100, result.Value!.Count);
        Assert.Equal(100, _repository.All.Count);
    }

    [Fact]
    public async Task Import_ignores_a_bad_entry_past_the_limit()
    {
        var inputs = Enumerable.Range(1, 100).Select(i => (RecipeInput?)new RecipeInput(Title: $"R{i}")).ToList();
        inputs.Add(new RecipeInput(Title: "Bad", ImageUrl: "javascript:x"));

        var result = await _service.ImportAsync("u", inputs, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
    }

    [Fact]
    public async Task List_filters_by_category_favorite_and_search()
    {
        _repository.Add(InMemoryRecipeRepository.Sample("u", "a", "Pancakes") with { Favorite = true });
        _repository.Add(InMemoryRecipeRepository.Sample("u", "b", "Chili") with { Category = "Dinner", Tags = ["Spicy"] });
        _repository.Add(InMemoryRecipeRepository.Sample("u", "c", "Salad") with
        {
            Category = "Lunch",
            Ingredients = [new Ingredient("1", "", "", "Romaine LETTUCE")],
        });
        _repository.Add(InMemoryRecipeRepository.Sample("other", "d", "Pancakes"));

        async Task<string[]> Titles(RecipeQuery q) =>
            (await _service.ListAsync("u", q, CancellationToken.None)).Select(r => r.Recipe.Title).Order().ToArray();

        Assert.Equal(["Chili", "Pancakes", "Salad"], await Titles(RecipeQuery.None));
        Assert.Equal(["Chili", "Pancakes", "Salad"], await Titles(new RecipeQuery(Category: "All")));
        Assert.Equal(["Chili"], await Titles(new RecipeQuery(Category: " Dinner ")));
        Assert.Equal(["Pancakes"], await Titles(new RecipeQuery(FavoritesOnly: true)));
        Assert.Equal(["Chili"], await Titles(new RecipeQuery(Search: " SPIC ")));
        Assert.Equal(["Salad"], await Titles(new RecipeQuery(Search: "lettuce")));
        Assert.Equal(["Pancakes"], await Titles(new RecipeQuery(Search: "pan")));
    }
}
