using System.Net;
using System.Text;
using System.Text.Json;
using RecipeVault.Application.Idempotency;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// <c>DELETE /api/me/data?parts=...</c>: the user chooses recipes, the meal plan, the shopping list,
/// or any of them together, and what they did not choose stays.
/// <see cref="DeleteAllDataEndpointTests"/> covers the request without a choice.
/// </summary>
public sealed class DeleteChosenDataTests : IDisposable
{
    private const string Me = "local-dev-user";
    private const string Them = "someone-else";
    private const string Plan = "meal-plan";
    private const string List = "shopping-list";
    private const string Everything = "recipes,keys,meal-plan,shopping-list";
    private const string ConfirmChosen = "delete-chosen-data";
    private const string ConfirmAllRecipes = "delete-all-my-recipes";

    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    /// <summary>Two users with one of everything each.</summary>
    private async Task AddEverythingAsync()
    {
        foreach (var user in new[] { Me, Them })
        {
            _api.Repository.Add(InMemoryRecipeRepository.Sample(user, $"r-{user}", "Soup"));
            _api.IdempotencyStore.Put(new IdempotencyRecord(
                IdempotencyKey.RecordId(user, IdempotentOperation.Create, "key-0000000001"),
                user, "create", "hash", IdempotencyRecord.Completed, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow, 201, []));
            foreach (var kind in new[] { Plan, List })
            {
                Assert.NotNull(await _api.Documents.TryCreateAsync(user, kind, "content", CancellationToken.None));
            }
        }
    }

    private Task<HttpResponseMessage> DeleteAsync(string query, params string[] confirm)
    {
        var request = new HttpRequestMessage(HttpMethod.Delete, "/api/me/data" + query);
        if (confirm.Length > 0)
        {
            request.Headers.TryAddWithoutValidation("X-Confirm-Delete-All", confirm);
        }

        return _api.Client.SendAsync(request);
    }

    private static async Task<string?> BadRequestAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.GetProperty("error").GetString();
    }

    /// <summary>What a user still has: recipes, key records, and the documents by kind.</summary>
    private string LeftOf(string user)
    {
        var left = new List<string>();
        if (_api.Repository.All.Any(r => r.UserId == user))
        {
            left.Add("recipes");
        }

        if (_api.IdempotencyStore.All.Any(r => r.UserId == user))
        {
            left.Add("keys");
        }

        left.AddRange(_api.Documents.Keys.Where(k => k.UserId == user).Select(k => k.Kind));
        return string.Join(",", left);
    }

    [Theory]
    [InlineData("recipes", "[\"recipes\"]", "meal-plan,shopping-list")]
    [InlineData("mealPlan", "[\"mealPlan\"]", "recipes,keys,shopping-list")]
    [InlineData("shoppingList", "[\"shoppingList\"]", "recipes,keys,meal-plan")]
    [InlineData("recipes,mealPlan", "[\"recipes\",\"mealPlan\"]", "shopping-list")]
    [InlineData("shoppingList,recipes", "[\"recipes\",\"shoppingList\"]", "meal-plan")]
    [InlineData("mealPlan,shoppingList", "[\"mealPlan\",\"shoppingList\"]", "recipes,keys")]
    [InlineData("shoppingList,mealPlan,recipes", "[\"recipes\",\"mealPlan\",\"shoppingList\"]", "")]
    [InlineData("recipes%2CmealPlan", "[\"recipes\",\"mealPlan\"]", "shopping-list")]
    public async Task Exactly_the_chosen_parts_are_deleted_and_a_repeat_changes_nothing(string parts, string answered, string left)
    {
        await AddEverythingAsync();

        foreach (var count in new[] { parts.Contains("recipes", StringComparison.Ordinal) ? 1 : 0, 0 })
        {
            var response = await DeleteAsync("?parts=" + parts, ConfirmChosen);

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal($$"""{"deletedCount":{{count}},"deletedParts":{{answered}}}""", await response.Content.ReadAsStringAsync());
            Assert.Equal(left, LeftOf(Me));
            Assert.Equal(Everything, LeftOf(Them));
        }
    }

    /// <summary>An older open tab sends no parts, and told its user that only the recipes would go.</summary>
    [Fact]
    public async Task Without_parts_only_the_recipes_go_and_the_answer_is_as_before()
    {
        await AddEverythingAsync();

        var response = await DeleteAsync(string.Empty, ConfirmAllRecipes);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("""{"deletedCount":1}""", await response.Content.ReadAsStringAsync());
        Assert.Equal("meal-plan,shopping-list", LeftOf(Me));
        Assert.Equal(Everything, LeftOf(Them));
    }

    [Theory]
    [InlineData("?parts=")]
    [InlineData("?parts")]
    [InlineData("?parts=,")]
    [InlineData("?parts=recipes,")]
    [InlineData("?parts=,mealPlan")]
    [InlineData("?parts=recipes,recipes")]
    [InlineData("?parts=recipes,mealPlan,recipes")]
    [InlineData("?parts=recipes&parts=mealPlan")]
    [InlineData("?parts=all")]
    [InlineData("?parts=None")]
    [InlineData("?parts=7")]
    [InlineData("?parts=Recipes")]
    [InlineData("?parts=mealplan")]
    [InlineData("?parts=meal-plan")]
    [InlineData("?parts=recipes,%20mealPlan")]
    [InlineData("?parts=recipes;mealPlan")]
    [InlineData("?parts=recipes,shares")]
    [InlineData("?parts=recipes%0D%0Aforged")]
    [InlineData("?parts=recipes%00")]
    public async Task A_bad_choice_is_400_and_deletes_nothing(string query)
    {
        await AddEverythingAsync();

        Assert.Equal(
            "parts must be one or more of recipes, mealPlan and shoppingList, separated by commas, each at most once.",
            await BadRequestAsync(await DeleteAsync(query, ConfirmChosen)));

        Assert.Equal(Everything, LeftOf(Me));
        Assert.DoesNotContain(_api.Logs.GetSnapshot(), r => r.Message.Contains("forged", StringComparison.Ordinal));
    }

    /// <summary>
    /// The value from before there was a choice included: an API that ignores <c>parts</c> accepts
    /// only that one, so a client must never be able to send it with a choice and succeed.
    /// </summary>
    [Theory]
    [InlineData()]
    [InlineData(ConfirmAllRecipes)]
    [InlineData("DELETE-CHOSEN-DATA")]
    [InlineData(ConfirmChosen, ConfirmChosen)]
    [InlineData(ConfirmChosen, ConfirmAllRecipes)]
    public async Task A_choice_without_its_own_confirmation_is_400_and_deletes_nothing(params string[] confirm)
    {
        await AddEverythingAsync();

        foreach (var query in new[] { "?parts=shoppingList", "?parts=recipes,mealPlan,shoppingList", "?parts=" })
        {
            Assert.Equal(
                "To delete the chosen data, send the header X-Confirm-Delete-All: delete-chosen-data.",
                await BadRequestAsync(await DeleteAsync(query, confirm)));
        }

        Assert.Equal(Everything, LeftOf(Me));
    }

    [Fact]
    public async Task The_confirmation_of_a_choice_without_parts_is_400_and_deletes_nothing()
    {
        await AddEverythingAsync();

        Assert.Equal(
            "To delete all your recipes, send the header X-Confirm-Delete-All: delete-all-my-recipes.",
            await BadRequestAsync(await DeleteAsync(string.Empty, ConfirmChosen)));

        Assert.Equal(Everything, LeftOf(Me));
    }

    [Fact]
    public async Task After_a_failure_part_way_the_same_request_finishes_the_job()
    {
        await AddEverythingAsync();
        _api.Documents.FailDeleteOf = List;

        var failed = await DeleteAsync("?parts=recipes,mealPlan,shoppingList", ConfirmChosen);

        Assert.Equal(HttpStatusCode.TooManyRequests, failed.StatusCode);
        Assert.Equal("3", Assert.Single(failed.Headers.GetValues("Retry-After")));
        Assert.Equal(List, LeftOf(Me));

        _api.Documents.FailDeleteOf = null;
        Assert.Equal(HttpStatusCode.OK, (await DeleteAsync("?parts=recipes,mealPlan,shoppingList", ConfirmChosen)).StatusCode);
        Assert.Equal(string.Empty, LeftOf(Me));
        Assert.Equal(Everything, LeftOf(Them));
    }

    /// <summary>A tab still holding the old plan must not bring it back with its next save.</summary>
    [Fact]
    public async Task A_deleted_meal_plan_is_empty_and_an_old_version_cannot_save_over_it()
    {
        Task<HttpResponseMessage> Save(string ifMatch)
        {
            var request = new HttpRequestMessage(HttpMethod.Put, "/api/meal-plan")
            {
                Content = new StringContent("""{"entries":[]}""", Encoding.UTF8, "application/json"),
            };
            request.Headers.TryAddWithoutValidation("If-Match", ifMatch);
            return _api.Client.SendAsync(request);
        }

        var old = Assert.Single((await Save("\"none\"")).Headers.GetValues("ETag"));
        Assert.Equal(HttpStatusCode.OK, (await DeleteAsync("?parts=mealPlan", ConfirmChosen)).StatusCode);

        Assert.Equal("\"none\"", Assert.Single((await _api.Client.GetAsync("/api/meal-plan")).Headers.GetValues("ETag")));
        Assert.Equal(HttpStatusCode.PreconditionFailed, (await Save(old)).StatusCode);
    }
}
