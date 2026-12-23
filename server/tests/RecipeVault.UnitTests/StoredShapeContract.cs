using System.Text.Json;
using System.Text.Json.Nodes;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Domain.Recipes;
using Xunit;
using static RecipeVault.Tests.StoredDocumentFixtures;

namespace RecipeVault.Tests;

/// <summary>
/// What every store must do with documents another version of the app wrote: keep the fields this
/// version does not know when it saves the document again, and read a document that lacks a field
/// this version expects. Run against the local file, the Cosmos DB stores over a database in this
/// process, and Cosmos DB through the emulator (linked into the Cosmos test project). Every test uses
/// fresh user ids, so a shared store is fine.
/// </summary>
public abstract class StoredShapeContract
{
    protected const string Plan = "meal-plan";
    protected const string List = "shopping-list";

    protected static readonly CancellationToken None = CancellationToken.None;

    /// <summary>Every field of a recipe but the two it is found by. A field added later is here by itself.</summary>
    public static TheoryData<string> RecipeFields => [.. FieldsOf<Recipe>().Except(["id", "userId"])];

    public static TheoryData<string> IngredientFields => [.. FieldsOf<Ingredient>()];

    protected abstract IRecipeRepository Recipes { get; }

    protected abstract IUserDocumentStore Documents { get; }

    protected abstract IRecipeShareStore Shares { get; }

    /// <summary>Puts a recipe into the store as it stands, without going through this version's types.</summary>
    protected abstract Task PutRecipeAsync(JsonObject recipe);

    /// <summary>The recipe exactly as stored.</summary>
    protected abstract Task<JsonObject> StoredRecipeAsync(string userId, string id);

    /// <summary>Puts a meal plan or shopping list into the store, with a field of the newer version around it too.</summary>
    protected abstract Task PutDocumentAsync(string userId, string kind, JsonObject content);

    /// <summary>The meal plan or shopping list exactly as stored, with what the store keeps around it.</summary>
    protected abstract Task<JsonObject> StoredDocumentAsync(string userId, string kind);

    /// <summary>Puts a share record and the lookup of its link into the store, leaving out one field of each.</summary>
    protected abstract Task PutShareAsync(RecipeShare share, string withoutInRecord, string withoutInLookup);

    protected RecipeService Service => new(Recipes, new NoSamples(), TimeProvider.System);

    protected static string NewUser(string label) => $"shape-{label}-{Guid.NewGuid():N}";

    private static IEnumerable<string> FieldsOf<T>() => typeof(T).GetProperties().Select(p => JsonNamingPolicy.CamelCase.ConvertName(p.Name));

    [Fact]
    public async Task A_newer_recipe_keeps_its_unknown_fields_through_an_edit_a_favorite_and_a_rating()
    {
        var user = NewUser("edit");
        await PutRecipeAsync(NewerRecipe(user, "r-1"));

        Assert.Equal(RecipeResultStatus.Ok, (await Service.UpdateAsync(user, "r-1", new RecipeInput(Favorite: true), None)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await Service.UpdateAsync(user, "r-1", new RecipeInput(Rating: 5), None)).Status);
        var current = (await Service.GetVersionedAsync(user, "r-1", None))!;
        var edited = await Service.UpdateIfMatchAsync(user, "r-1", new RecipeInput(Title: "Better toast", ImageUrl: ""), current.Version, None);

        Assert.Equal(RecipeResultStatus.Ok, edited.Status);
        var stored = await StoredRecipeAsync(user, "r-1");
        Assert.True(SameJson(NewerValue(), stored[Extra]), stored.ToJsonString());
        Assert.Equal(new Dictionary<string, string> { ["i-1"] = "NEWER-ONLY first", ["i-2"] = "NEWER-ONLY second" }, ExtraByRow(stored["ingredients"]));
        Assert.Equal(("Better toast", 5, true), ((string)stored["title"]!, (int)stored["rating"]!, (bool)stored["favorite"]!));

        // A field this version knows and the user cleared is gone, not brought back as an unknown one.
        Assert.False(stored.ContainsKey("imageUrl"));
        Assert.Equal(edited.Version, (await Service.GetVersionedAsync(user, "r-1", None))!.Version);
    }

    /// <summary>
    /// What the web app's form sends: every field this version knows, and each ingredient built anew
    /// from its four. Nothing in it says that there is more, so the store alone has to know.
    /// </summary>
    [Fact]
    public async Task A_newer_recipe_keeps_its_unknown_fields_when_it_is_saved_whole()
    {
        var user = NewUser("whole");
        await PutRecipeAsync(NewerRecipe(user, "r-1"));
        var whole = new RecipeInput(
            Title: "All new",
            Description: "New.",
            Category: "Dinner",
            Difficulty: "Hard",
            PrepTime: 10,
            CookTime: 20,
            Servings: 6,
            Rating: 2,
            Favorite: true,
            Tags: ["new"],
            Ingredients: [new IngredientInput("i-1", "9", "g", "salt"), new IngredientInput("i-2", "8", "ml", "milk")],
            Steps: ["New step."],
            Notes: "New notes.",
            ImageUrl: "https://example.com/new.jpg",
            SourceUrl: "https://example.com/new");

        var read = (await Service.GetVersionedAsync(user, "r-1", None))!;
        Assert.Equal(RecipeResultStatus.Ok, (await Service.UpdateIfMatchAsync(user, "r-1", whole, read.Version, None)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await Service.UpdateAsync(user, "r-1", whole, None)).Status);

        var stored = await StoredRecipeAsync(user, "r-1");
        Assert.Equal("All new", (string)stored["title"]!);
        Assert.True(SameJson(NewerValue(), stored[Extra]), stored.ToJsonString());
        Assert.Equal(["salt", "milk"], stored["ingredients"]!.AsArray().Select(i => (string)i!["item"]!));
        Assert.Equal(new Dictionary<string, string> { ["i-1"] = "NEWER-ONLY first", ["i-2"] = "NEWER-ONLY second" }, ExtraByRow(stored["ingredients"]));
    }

    [Fact]
    public async Task An_ingredient_keeps_its_unknown_fields_by_its_id()
    {
        var user = NewUser("rows");
        await PutRecipeAsync(NewerRecipe(user, "r-1"));

        // The first is removed, the second is changed and moved down, and one is new.
        await Service.UpdateAsync(
            user,
            "r-1",
            new RecipeInput(Ingredients: [new IngredientInput("i-3", "1", "", "egg"), new IngredientInput("i-2", "2", "tbsp", "oil")]),
            None);

        var stored = await StoredRecipeAsync(user, "r-1");
        Assert.Equal(["egg", "oil"], stored["ingredients"]!.AsArray().Select(i => (string)i!["item"]!));
        Assert.Equal(new Dictionary<string, string> { ["i-2"] = "NEWER-ONLY second" }, ExtraByRow(stored["ingredients"]));
    }

    /// <summary>Imported and older recipes hold ingredients with the same id, or with none.</summary>
    [Theory]
    [InlineData("same")]
    [InlineData(null)]
    public async Task Ingredients_with_a_repeated_or_missing_id_keep_their_unknown_fields(string? id)
    {
        var user = NewUser("ids");
        var newer = NewerRecipe(user, "r-1");
        var rows = new JsonArray();
        foreach (var item in new[] { "plain", "first", "second" })
        {
            var row = new JsonObject { ["amount"] = "1", ["unit"] = "", ["item"] = item };
            if (id is not null)
            {
                row["id"] = id;
            }

            // The first has no unknown field, and must not be given another's.
            if (item != "plain")
            {
                row[Extra] = item;
            }

            rows.Add(row);
        }

        newer["ingredients"] = rows;
        await PutRecipeAsync(newer);

        Assert.Equal(RecipeResultStatus.Ok, (await Service.UpdateAsync(user, "r-1", new RecipeInput(Favorite: true), None)).Status);

        var stored = (await StoredRecipeAsync(user, "r-1"))["ingredients"]!.AsArray();
        Assert.Equal(["plain", "first", "second"], stored.Select(row => (string)row!["item"]!));
        Assert.Equal([null, "first", "second"], stored.Select(row => (string?)row![Extra]));
    }

    [Fact]
    public async Task A_newer_recipe_changed_meanwhile_is_not_overwritten()
    {
        var user = NewUser("stale");
        await PutRecipeAsync(NewerRecipe(user, "r-1"));
        var read = (await Recipes.GetForUpdateAsync(user, "r-1", None))!;

        // Only the field this version cannot see changes, and that is a change all the same.
        var changed = NewerRecipe(user, "r-1");
        changed[Extra] = "changed";
        await PutRecipeAsync(changed);

        Assert.NotEqual(read.Version, (await Recipes.GetForUpdateAsync(user, "r-1", None))!.Version);
        Assert.Equal(ReplaceStatus.Conflict, (await Recipes.ReplaceAsync(read.Recipe with { Title = "Lost" }, read.Version, None)).Status);
        Assert.Equal("changed", (string)(await StoredRecipeAsync(user, "r-1"))[Extra]!);
    }

    [Fact]
    public async Task A_recipes_unknown_fields_count_towards_the_size_of_all_and_of_one()
    {
        var user = NewUser("size");
        var large = NewerRecipe(user, "r-1");
        // Not larger: a save of 1 MB sometimes crashes the Cosmos DB emulator. The notes below are
        // refused before anything is sent.
        large[Extra] = new string('n', 50_000);
        await PutRecipeAsync(large);

        Assert.True(await Recipes.HoldsMoreThanAsync(user, 50_000, new HashSet<string>(), None));
        Assert.False(await Recipes.HoldsMoreThanAsync(user, 60_000, new HashSet<string>(), None));

        // They fit without the unknown field, and not with it.
        var read = (await Recipes.GetForUpdateAsync(user, "r-1", None))!;
        var notes = new string('n', RecipeBatchLimitBytes - 25_000);
        await Assert.ThrowsAnyAsync<InvalidOperationException>(
            () => Recipes.ReplaceAsync(read.Recipe with { Notes = notes }, read.Version, None));
        Assert.Equal(string.Empty, (string)(await StoredRecipeAsync(user, "r-1"))["notes"]!);
    }

    private const int RecipeBatchLimitBytes = Infrastructure.RecipeBatchLimit.MaxBatchBytes;

    /// <summary>Every operation on one recipe, and the searches that go through its fields.</summary>
    [Theory]
    [MemberData(nameof(RecipeFields))]
    public async Task An_older_recipe_without_a_field_can_be_read_shared_edited_and_deleted(string field)
    {
        var user = NewUser("old");
        await PutRecipeAsync(PlainRecipe(user, "r-1", without: field));

        var read = (await Recipes.GetForUpdateAsync(user, "r-1", None))!;
        AssertWhole(read.Recipe);
        var many = Assert.Single(await Recipes.GetManyAsync(user, ["r-1"], None));
        AssertWhole(many.Recipe);
        Assert.Equal(read.Version, many.Version);
        Assert.False(await Recipes.HoldsMoreThanAsync(user, 10_000, new HashSet<string>(), None));
        foreach (var search in new[] { "no such text", "#quick", "#quick toast" })
        {
            _ = new RecipeQuery(Search: search, Category: "Breakfast", FavoritesOnly: false).Apply([read]);
        }

        var sharing = new RecipeSharingService(Recipes, Shares);
        var token = (await sharing.TurnOnAsync(user, "r-1", None)).Token;
        Assert.Equal(read.Recipe.Title, (await new SharedRecipeReader(Recipes, Shares).ReadAsync(token, None))!.Title);

        Assert.Equal(RecipeResultStatus.Ok, (await Service.UpdateAsync(user, "r-1", new RecipeInput(Favorite: true), None)).Status);
        Assert.True(await sharing.IsSharedAsync(user, "r-1", None));
        Assert.True(await new RecipeDeletionService(Service, sharing).DeleteAsync(user, "r-1", None));
    }

    [Fact]
    public async Task An_older_recipe_reads_with_the_defaults_of_a_new_one()
    {
        var user = NewUser("defaults");
        await PutRecipeAsync(PlainRecipe(user, "r-1", without: [.. FieldsOf<Recipe>().Except(["id", "userId"])]));
        var nulls = PlainRecipe(user, "r-2");
        nulls["servings"] = null;
        nulls["tags"] = null;
        await PutRecipeAsync(nulls);

        var bare = (await Recipes.GetForUpdateAsync(user, "r-1", None))!.Recipe;
        AssertWhole(bare);
        Assert.Equal(
            (RecipeRules.DefaultCategory, RecipeRules.DefaultDifficulty, RecipeRules.PrepTime.Default, RecipeRules.CookTime.Default, RecipeRules.Servings.Default),
            (bare.Category, bare.Difficulty, bare.PrepTime, bare.CookTime, bare.Servings));
        Assert.NotEmpty(bare.Title);
        Assert.Null(bare.ImageUrl);

        // A field that is there but null is as good as missing.
        var read = (await Recipes.GetForUpdateAsync(user, "r-2", None))!.Recipe;
        Assert.Equal(RecipeRules.Servings.Default, read.Servings);
        Assert.Empty(read.Tags);
        Assert.Equal("Toast", read.Title);
    }

    [Theory]
    [MemberData(nameof(IngredientFields))]
    public async Task An_older_ingredient_without_a_field_can_be_read_and_searched(string field)
    {
        var user = NewUser("old-row");
        var recipe = PlainRecipe(user, "r-1");
        recipe["ingredients"]![0]!.AsObject().Remove(field);
        await PutRecipeAsync(recipe);

        var read = (await Recipes.GetForUpdateAsync(user, "r-1", None))!;

        AssertWhole(read.Recipe);
        Assert.Single(new RecipeQuery(Search: "butter").Apply([read]));
    }

    [Fact]
    public async Task A_newer_meal_plan_keeps_its_unknown_fields_and_those_of_its_entries()
    {
        var user = NewUser("plan");
        await PutDocumentAsync(user, Plan, NewerPlan());
        var service = new UserDocumentService<IReadOnlyList<MealPlanEntryInput>, MealPlan>(Documents, UserDocumentKinds.MealPlan);
        var (_, version) = await service.GetAsync(user, None);

        // The first entry is dropped, the second moved to another day, and one is new.
        var saved = await service.SaveAsync(
            user,
            [new MealPlanEntryInput("e-3", "2026-12-26", "r-3", "Pie", 2), new MealPlanEntryInput("e-2", "2026-12-31", "r-2", "Goose", 8)],
            version,
            None);

        Assert.Equal(UserDocumentSaveStatus.Saved, saved.Status);
        var stored = await StoredDocumentAsync(user, Plan);
        Assert.Equal(["Pie", "Goose"], stored["content"]!["entries"]!.AsArray().Select(e => (string)e!["title"]!));
        AssertKept(stored, "entries", new() { ["e-2"] = "NEWER-ONLY second" });
        Assert.Equal(saved.Version, (await service.GetAsync(user, None)).Version);
    }

    [Fact]
    public async Task A_newer_shopping_list_keeps_its_unknown_fields_and_those_of_its_items()
    {
        var user = NewUser("list");
        await PutDocumentAsync(user, List, NewerList());
        var service = new UserDocumentService<IReadOnlyList<ShoppingItemInput>, ShoppingList>(Documents, UserDocumentKinds.ShoppingList);
        var (_, version) = await service.GetAsync(user, None);

        var saved = await service.SaveAsync(
            user,
            [new ShoppingItemInput("s-1", "3", "cups", "flour", true, []), new ShoppingItemInput("s-2", "", "", "salt", false, [])],
            version,
            None);

        Assert.Equal(UserDocumentSaveStatus.Saved, saved.Status);
        var stored = await StoredDocumentAsync(user, List);
        Assert.True((bool)stored["content"]!["items"]![0]!["checked"]!);
        AssertKept(stored, "items", new() { ["s-1"] = "NEWER-ONLY first", ["s-2"] = "NEWER-ONLY second" });
    }

    [Fact]
    public async Task An_older_meal_plan_and_shopping_list_read_with_defaults()
    {
        var user = NewUser("old-documents");
        await PutDocumentAsync(user, Plan, Parse("""{ "entries": [{ "id": "e-1", "date": "2026-12-24" }, {}] }"""));
        await PutDocumentAsync(user, List, Parse("""{ "items": [{ "id": "s-1", "item": "flour" }, {}] }"""));
        var empty = NewUser("old-empty");
        await PutDocumentAsync(empty, Plan, []);
        await PutDocumentAsync(empty, List, []);

        var plan = (await Documents.GetAsync<MealPlan>(user, Plan, None))!.Document;
        Assert.Equal([new("e-1", "2026-12-24", "", "", RecipeRules.Servings.Default), new("", "", "", "", RecipeRules.Servings.Default)], plan.Entries);
        var list = (await Documents.GetAsync<ShoppingList>(user, List, None))!.Document;
        Assert.Equal(["flour", ""], list.Items.Select(i => i.Item));
        Assert.All(list.Items, AssertNoNulls);
        Assert.All(list.Items, item => Assert.Empty(item.Sources));
        Assert.Empty((await Documents.GetAsync<MealPlan>(empty, Plan, None))!.Document.Entries);
        Assert.Empty((await Documents.GetAsync<ShoppingList>(empty, List, None))!.Document.Items);
    }

    /// <summary>A record or lookup that lacks what says whose link it is opens nothing, and does not fail either.</summary>
    [Theory]
    [InlineData("tokenHash", "")]
    [InlineData("recipeCreatedAt", "")]
    [InlineData("", "recipeId")]
    [InlineData("", "owner")]
    public async Task A_share_without_a_field_opens_nothing_and_can_be_turned_off(string withoutInRecord, string withoutInLookup)
    {
        var user = NewUser("share");
        await PutRecipeAsync(PlainRecipe(user, "r-1"));
        var token = ShareToken.New();
        await PutShareAsync(new RecipeShare(user, "r-1", ShareToken.Hash(token), "2025-01-01T00:00:00.000Z"), withoutInRecord, withoutInLookup);
        var sharing = new RecipeSharingService(Recipes, Shares);

        Assert.Null(await new SharedRecipeReader(Recipes, Shares).ReadAsync(token, None));

        await sharing.TurnOffAsync(user, "r-1", None);
        Assert.False(await sharing.IsSharedAsync(user, "r-1", None));
    }

    private static void AssertKept(JsonObject stored, string rows, Dictionary<string, string> expectedRows)
    {
        Assert.Equal("around", (string)stored[Extra]!);
        Assert.True(SameJson(NewerValue(), stored["content"]![Extra]), stored.ToJsonString());
        Assert.Equal(expectedRows, ExtraByRow(stored["content"]![rows]));
    }

    private static void AssertWhole(Recipe recipe)
    {
        AssertNoNulls(recipe, nameof(Recipe.ImageUrl), nameof(Recipe.SourceUrl), nameof(Recipe.Photo));
        Assert.InRange(recipe.Servings, RecipeRules.Servings.Min, RecipeRules.Servings.Max);
        Assert.All(recipe.Ingredients, ingredient => AssertNoNulls(ingredient));
    }

    private static void AssertNoNulls(ShoppingItem item) => AssertNoNulls(item, []);

    private static void AssertNoNulls(object value, params string[] optional) =>
        Assert.All(
            value.GetType().GetProperties().Where(p => !optional.Contains(p.Name)),
            property => Assert.True(property.GetValue(value) is not null, $"{property.Name} is null."));

    protected sealed class NoSamples : ISampleRecipeSource
    {
        public IReadOnlyList<Recipe> ForUser(string userId) => [];
    }
}

/// <summary>
/// The rest of <see cref="StoredShapeContract"/>, for the stores that can also list in order and save
/// several recipes in one step: all but the Cosmos DB stores without a Cosmos DB.
/// </summary>
public abstract class StoredShapeListContract : StoredShapeContract
{
    protected abstract IRecipePageReader Pages { get; }

    [Fact]
    public async Task Other_writes_leave_a_newer_recipe_as_it_is()
    {
        var user = NewUser("others");
        var newer = NewerRecipe(user, "r-1");
        await PutRecipeAsync(newer);
        await PutRecipeAsync(PlainRecipe(user, "r-2"));

        await Service.CreateAsync(user, new RecipeInput(Title: "New"), None);
        await Service.ImportAsync(user, [new RecipeInput(Title: "Imported")], None);
        await Service.UpdateAsync(user, "r-2", new RecipeInput(Rating: 1), None);
        await Service.DeleteAsync(user, "r-2", None);
        await Recipes.SeedSamplesOnceAsync(user, [], None);
        await Recipes.RestoreSamplesAsync(user, [], None);

        var stored = await StoredRecipeAsync(user, "r-1");
        Assert.True(SameJson(newer, stored), stored.ToJsonString());
    }

    /// <summary>The unpaged list, the paged one, and both with the searches that failed.</summary>
    [Theory]
    [MemberData(nameof(RecipeFields))]
    public async Task An_older_recipe_without_a_field_is_listed_paged_and_searched(string field)
    {
        var user = NewUser("old-list");
        await PutRecipeAsync(PlainRecipe(user, "whole"));
        await PutRecipeAsync(PlainRecipe(user, "older", without: field));
        var paging = new RecipePageService(Recipes, Pages, new NoSamples(), TimeProvider.System);

        foreach (var query in new[] { RecipeQuery.None, new(Search: "#quick toast"), new(Search: "butter"), new(Category: "Breakfast") })
        {
            var listed = await Service.ListAsync(user, query, None);
            Assert.Contains(listed, r => r.Recipe.Id == "whole");
            Assert.True(query != RecipeQuery.None || listed.Count == 2, "The older recipe is not listed.");

            var paged = new List<string>();
            string? next = null;
            do
            {
                var page = (await paging.ListPageAsync(user, query, 1, next, None)).Value!;
                paged.AddRange(page.Recipes.Select(r => r.Recipe.Id));
                next = page.ContinuationToken;
            }
            while (next is not null);
            Assert.Equal(listed.Select(r => r.Recipe.Id), paged);
        }
    }
}
