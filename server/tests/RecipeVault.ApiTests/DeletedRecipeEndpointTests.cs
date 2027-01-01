using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Deleting a recipe so that it can be undone, and <c>/api/deleted-recipes</c>: the exact answers, every
/// refusal, and that hostile input reaches neither the store nor a log.
/// </summary>
public sealed class DeletedRecipeEndpointTests : IDisposable
{
    private const string Me = "local-dev-user";
    private const string Them = "someone-else";
    private const string List = "/api/deleted-recipes";
    private const string SwitchedOff =
        "Recipes cannot be deleted for a few minutes while the app is updated. Nothing was deleted.";

    private static readonly DateTimeOffset Now = new(2026, 12, 31, 10, 0, 0, TimeSpan.Zero);
    private static readonly string UnknownId = "deleted-" + new string('a', 64);

    private readonly MovableClock _clock = new(Now);
    private readonly TestApi _api;

    public DeletedRecipeEndpointTests()
    {
        _api = TestApi.LocalDevWith(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(_clock);
        });
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1"));
    }

    public void Dispose() => _api.Dispose();

    private static StringContent Json(string body = "{}", string type = "application/json") => new(body, Encoding.UTF8, type);

    private static string RestoreOf(string deletedId) => $"{List}/{deletedId}/restore";

    private static string[] Names(JsonElement body) => body.EnumerateObject().Select(p => p.Name).ToArray();

    private static async Task<JsonElement> BodyOf(HttpResponseMessage response, HttpStatusCode status = HttpStatusCode.OK)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static async Task AssertError(HttpResponseMessage response, HttpStatusCode status, string message)
    {
        var body = await BodyOf(response, status);
        Assert.Equal(["error"], Names(body));
        Assert.Equal(message, body.GetProperty("error").GetString());
    }

    private static async Task AssertNoContent(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        Assert.Empty(await response.Content.ReadAsStringAsync());
    }

    private static async Task<string> DeleteWithUndo(TestApi api, string id = "r-1")
    {
        var body = await BodyOf(await api.Client.DeleteAsync($"/api/recipes/{id}?undo=true"));
        return body.GetProperty("deletedId").GetString()!;
    }

    private static Task<HttpResponseMessage> Restore(TestApi api, string deletedId) =>
        api.Client.PostAsync(RestoreOf(deletedId), Json());

    private static Task<HttpResponseMessage> DeleteMyData(TestApi api, string query, string confirm)
    {
        var request = new HttpRequestMessage(HttpMethod.Delete, "/api/me/data" + query);
        request.Headers.Add("X-Confirm-Delete-All", confirm);
        return api.Client.SendAsync(request);
    }

    private static Task<HttpResponseMessage> Empty(TestApi api) => Empty(api, List, "delete-chosen-data");

    /// <summary>A DELETE of this path with the header once for each value; without values, without it.</summary>
    private static Task<HttpResponseMessage> Empty(TestApi api, string path, params string[] confirm)
    {
        var request = new HttpRequestMessage(HttpMethod.Delete, path);
        foreach (var value in confirm)
        {
            Assert.True(request.Headers.TryAddWithoutValidation("X-Confirm-Delete-All", value));
        }

        return api.Client.SendAsync(request);
    }

    private static async Task SavePhoto(TestApi api, string id)
    {
        var content = new ByteArrayContent(TestJpeg.Make());
        content.Headers.ContentType = new MediaTypeHeaderValue("image/jpeg");
        Assert.Equal(HttpStatusCode.OK, (await api.Client.PutAsync($"/api/recipes/{id}/photo", content)).StatusCode);
    }

    // ---- DELETE /api/recipes/{id}

    [Fact]
    public async Task A_delete_with_undo_answers_the_id_of_the_kept_recipe()
    {
        var body = await BodyOf(await _api.Client.DeleteAsync("/api/recipes/r-1?undo=true"));

        Assert.Equal(["deleted", "id", "deletedId"], Names(body));
        Assert.True(body.GetProperty("deleted").GetBoolean());
        Assert.Equal("r-1", body.GetProperty("id").GetString());
        Assert.Matches(@"\Adeleted-[0-9a-f]{64}\z", body.GetProperty("deletedId").GetString());
        Assert.Empty(_api.Repository.All);
        Assert.Equal([body.GetProperty("deletedId").GetString()!], _api.DeletedStore.KeptIds);
    }

    /// <summary>A tab from before recipes were kept gets what it always got, and its recipe is kept all the same.</summary>
    [Theory]
    [InlineData("")]
    [InlineData("?undo")]
    [InlineData("?undo=")]
    [InlineData("?undo=false")]
    [InlineData("?undo=TRUE")]
    [InlineData("?undo=1")]
    [InlineData("?undo=true%00")]
    [InlineData("?undo=true&undo=true")]
    [InlineData("?undo[]=true")]
    public async Task A_delete_without_exactly_one_undo_true_gives_the_old_answer_and_keeps_the_recipe(string query)
    {
        var response = await _api.Client.DeleteAsync("/api/recipes/r-1" + query);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("""{"deleted":true,"id":"r-1"}""", await response.Content.ReadAsStringAsync());
        Assert.Single(_api.DeletedStore.KeptIds);
    }

    [Fact]
    public async Task A_delete_with_undo_has_the_same_refusals_as_without()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Them, "theirs"));

        await AssertError(await _api.Client.DeleteAsync("/api/recipes/missing?undo=true"), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertError(await _api.Client.DeleteAsync("/api/recipes/theirs?undo=true"), HttpStatusCode.NotFound, "Recipe not found.");

        var malformed = new HttpRequestMessage(HttpMethod.Delete, "/api/recipes/r-1?undo=true");
        malformed.Headers.TryAddWithoutValidation("If-Match", "nonsense");
        Assert.Equal(HttpStatusCode.BadRequest, (await _api.Client.SendAsync(malformed)).StatusCode);

        var stale = new HttpRequestMessage(HttpMethod.Delete, "/api/recipes/r-1?undo=true");
        stale.Headers.TryAddWithoutValidation("If-Match", "\"another-version\"");
        var refused = await _api.Client.SendAsync(stale);
        Assert.Equal(HttpStatusCode.PreconditionFailed, refused.StatusCode);
        Assert.Equal((await _api.Client.GetAsync("/api/recipes/r-1")).Headers.ETag, refused.Headers.ETag);

        Assert.Equal(2, _api.Repository.All.Count);
        Assert.Equal(0, _api.DeletedStore.Count);
    }

    [Fact]
    public async Task A_conditional_delete_at_the_current_version_is_kept_too()
    {
        var current = (await _api.Client.GetAsync("/api/recipes/r-1")).Headers.ETag!;
        var request = new HttpRequestMessage(HttpMethod.Delete, "/api/recipes/r-1?undo=true");
        request.Headers.IfMatch.Add(current);

        var body = await BodyOf(await _api.Client.SendAsync(request));

        Assert.Equal([body.GetProperty("deletedId").GetString()!], _api.DeletedStore.KeptIds);
    }

    [Fact]
    public async Task A_delete_with_undo_of_a_recipe_too_large_to_keep_is_422_and_it_stays()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "huge") with { Notes = new string('x', 2_000_000) });

        await AssertError(
            await _api.Client.DeleteAsync("/api/recipes/huge?undo=true"),
            HttpStatusCode.UnprocessableEntity,
            "This recipe is too large to keep for 30 days. Shorten it first, or use Delete My Data.");

        Assert.Contains(_api.Repository.All, r => r.Id == "huge");
        Assert.Equal(0, _api.DeletedStore.Count);
    }

    // ---- The switch

    /// <summary>The line in the log, and the check from outside that docs/DATABASE.md describes.</summary>
    [Theory]
    [InlineData("DeletedRecipes:Enabled", "true", true)]
    [InlineData("DeletedRecipes:Enabled", "false", false)]
    [InlineData("DeletedRecipes:Enabled", "SECRET", false)]
    [InlineData("DeletedRecipe:Enabled", "false", true)]
    public async Task The_switch_is_logged_once_at_start_and_shows_in_the_delete_of_no_recipe(string name, string value, bool isOn)
    {
        using var api = TestApi.LocalDev((name, value));

        var response = await api.Client.DeleteAsync("/api/recipes/no-such-recipe?undo=true");

        if (isOn)
        {
            await AssertError(response, HttpStatusCode.NotFound, "Recipe not found.");
        }
        else
        {
            await AssertError(response, HttpStatusCode.Conflict, SwitchedOff);
        }

        var line = Assert.Single(
            api.Logs.GetSnapshot(), r => r.Message.StartsWith("Recently deleted (DeletedRecipes:Enabled)", StringComparison.Ordinal));
        Assert.Equal(LogLevel.Information, line.Level);
        Assert.Equal($"Recently deleted (DeletedRecipes:Enabled) is {(isOn ? "on" : "off")}.", line.Message);
        Assert.DoesNotContain(api.Logs.GetSnapshot(), r => r.Message.Contains("SECRET", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("false")]
    [InlineData("off")]
    [InlineData("")]
    public async Task With_the_switch_off_a_delete_with_undo_is_409_and_an_old_one_is_for_good(string setting)
    {
        using var api = TestApi.LocalDev(("DeletedRecipes:Enabled", setting));
        api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1"));

        await AssertError(await api.Client.DeleteAsync("/api/recipes/r-1?undo=true"), HttpStatusCode.Conflict, SwitchedOff);
        Assert.Single(api.Repository.All);

        var old = await api.Client.DeleteAsync("/api/recipes/r-1");
        Assert.Equal("""{"deleted":true,"id":"r-1"}""", await old.Content.ReadAsStringAsync());
        Assert.Empty(api.Repository.All);
        Assert.Equal(0, api.DeletedStore.Count);
        Assert.Equal(
            setting == "false" ? 0 : 1,
            api.Logs.GetSnapshot().Count(r => r.Level == LogLevel.Warning && r.Message.StartsWith("DeletedRecipes:Enabled", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task With_the_switch_off_what_is_kept_can_still_be_listed_restored_and_erased()
    {
        using var api = TestApi.LocalDev(("DeletedRecipes:Enabled", "false"));
        var ids = Enumerable.Range(1, 3)
            .Select(i => api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, $"k-{i}"), DateTimeOffset.UtcNow))
            .ToList();

        Assert.Equal(3, (await BodyOf(await api.Client.GetAsync(List))).GetProperty("recipes").GetArrayLength());
        await BodyOf(await Restore(api, ids[0]));
        await AssertNoContent(await api.Client.DeleteAsync($"{List}/{ids[1]}"));
        await AssertNoContent(await Empty(api));

        Assert.Equal(["k-1"], api.Repository.All.Select(r => r.Id));
        Assert.Equal(0, api.DeletedStore.Count);
    }

    // ---- GET /api/deleted-recipes

    [Fact]
    public async Task The_list_is_exactly_this_json()
    {
        var empty = await _api.Client.GetAsync(List);
        Assert.Equal("""{"recipes":[],"full":false}""", await empty.Content.ReadAsStringAsync());

        var id = await DeleteWithUndo(_api);
        var response = await _api.Client.GetAsync(List);

        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        Assert.Equal(
            $$"""{"recipes":[{"deletedId":"{{id}}","recipeId":"r-1","title":"Toast","deletedAt":"2026-12-31T10:00:00.000Z","daysLeft":30}],"full":false}""",
            await response.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task The_list_is_newest_first_without_expired_recipes_or_those_of_others()
    {
        _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "expired"), Now.AddDays(-30));
        _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "last-day"), Now.AddDays(-30).AddSeconds(1));
        _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "middle"), Now.AddDays(-1));
        _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Them, "theirs"), Now);

        var recipes = (await BodyOf(await _api.Client.GetAsync(List))).GetProperty("recipes").EnumerateArray().ToList();

        Assert.Equal(["middle", "last-day"], recipes.Select(r => r.GetProperty("recipeId").GetString()));
        Assert.Equal([29, 1], recipes.Select(r => r.GetProperty("daysLeft").GetInt32()));
    }

    [Theory]
    [InlineData(99, null, false)]
    [InlineData(100, null, true)]
    [InlineData(1, 18_999_999L, false)]
    [InlineData(1, 19_000_000L, true)]
    public async Task The_list_says_when_it_is_full(int count, long? bytes, bool full)
    {
        for (var i = 0; i < count; i++)
        {
            _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, $"k-{i}"), Now, bytes);
        }

        Assert.Equal(full, (await BodyOf(await _api.Client.GetAsync(List))).GetProperty("full").GetBoolean());
    }

    // ---- POST /api/deleted-recipes/{id}/restore

    [Fact]
    public async Task A_restore_answers_the_whole_recipe_with_its_version_and_photo()
    {
        await SavePhoto(_api, "r-1");
        var before = await (await _api.Client.GetAsync("/api/recipes/r-1")).Content.ReadAsStringAsync();
        var id = await DeleteWithUndo(_api);
        Assert.Equal(HttpStatusCode.NotFound, (await _api.Client.GetAsync("/api/recipes/r-1/photo")).StatusCode);

        var response = await Restore(_api, id);

        Assert.Equal($$"""{"recipe":{{before}},"newId":false}""", await response.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        var after = await _api.Client.GetAsync("/api/recipes/r-1");
        Assert.NotNull(response.Headers.ETag);
        Assert.Equal(after.Headers.ETag, response.Headers.ETag);
        Assert.Equal(TestJpeg.Make(), await _api.Client.GetByteArrayAsync("/api/recipes/r-1/photo"));
        Assert.Equal(0, (await BodyOf(await _api.Client.GetAsync(List))).GetProperty("recipes").GetArrayLength());
    }

    [Fact]
    public async Task The_same_restore_after_a_lost_answer_gets_the_same_answer_and_makes_no_second_recipe()
    {
        var id = await DeleteWithUndo(_api);
        _api.DeletedStore.After = name => name == InMemoryDeletedRecipeStore.Restore
            ? throw new RecipeStoreException(RecipeStoreFailureKind.Unavailable, null, null, new TimeoutException())
            : Task.CompletedTask;
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Restore(_api, id)).StatusCode);
        _api.DeletedStore.After = null;

        var second = await Restore(_api, id);
        var third = await Restore(_api, id);

        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        Assert.Equal(await second.Content.ReadAsStringAsync(), await third.Content.ReadAsStringAsync());
        Assert.Equal(second.Headers.ETag, third.Headers.ETag);
        Assert.Single(_api.Repository.All);
    }

    [Fact]
    public async Task Restores_at_the_same_moment_give_one_recipe()
    {
        var id = await DeleteWithUndo(_api);

        var responses = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Restore(_api, id)));

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        Assert.Single(_api.Repository.All);
    }

    [Fact]
    public async Task When_the_old_id_is_taken_the_recipe_comes_back_under_a_new_one()
    {
        var id = await DeleteWithUndo(_api);
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1", "Another"));

        var body = await BodyOf(await Restore(_api, id));

        Assert.True(body.GetProperty("newId").GetBoolean());
        var newId = body.GetProperty("recipe").GetProperty("id").GetString();
        Assert.True(Guid.TryParse(newId, out _));
        Assert.Equal("Toast", _api.Repository.All.Single(r => r.Id == newId).Title);
        Assert.Equal("Another", _api.Repository.All.Single(r => r.Id == "r-1").Title);
    }

    [Fact]
    public async Task A_link_of_the_deleted_recipe_stays_dead_after_the_restore()
    {
        using var api = SharingApi.Api();
        var token = await SharingApi.TurnOn(api);

        await BodyOf(await Restore(api, await DeleteWithUndo(api)));

        await SharingApi.AssertDead(await SharingApi.Open(api, token));
    }

    [Fact]
    public async Task What_is_gone_expired_or_somebody_elses_is_the_same_404()
    {
        var expired = _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "expired"), Now.AddDays(-30));
        var theirs = _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Them, "theirs"), Now);

        foreach (var id in new[] { UnknownId, expired, theirs })
        {
            await AssertError(await Restore(_api, id), HttpStatusCode.NotFound, "Recipe not found.");
        }

        Assert.Equal(["r-1"], _api.Repository.All.Select(r => r.Id));
        Assert.Equal(2, _api.DeletedStore.KeptIds.Count);
    }

    [Fact]
    public async Task Each_limit_refuses_a_restore_with_its_own_code_and_keeps_the_recipe()
    {
        var plain = _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "plain"), Now);
        var large = _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "large") with { Notes = new string('n', 50_000) }, Now);
        await SavePhoto(_api, "r-1");
        var withPhoto = await DeleteWithUndo(_api);

        for (var i = 0; i < RecipePhotoService.MaxPhotosPerUser; i++)
        {
            _api.PhotoStore.Add(Me, $"p-{i}", "hash", [1]);
        }

        await AssertRefused(withPhoto, RecipePhotoService.LimitReachedMessage, "photos");

        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "huge") with { Notes = new string('x', RecipeStorageLimit.MaxBytesPerUser) });
        await AssertRefused(large, RecipeStorageLimit.LimitReachedMessage, "storage");

        for (var i = 1; i < RecipeService.MaxRecipesPerUser; i++)
        {
            _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, $"full-{i}"));
        }

        await AssertRefused(plain, RecipeLimit.LimitReachedMessage, "recipes");
        Assert.Equal(3, _api.DeletedStore.KeptIds.Count);

        async Task AssertRefused(string id, string message, string code)
        {
            var body = await BodyOf(await Restore(_api, id), HttpStatusCode.UnprocessableEntity);
            Assert.Equal(["error", "code"], Names(body));
            Assert.Equal(message, body.GetProperty("error").GetString());
            Assert.Equal(code, body.GetProperty("code").GetString());
        }
    }

    // ---- Hostile input

    public static TheoryData<string> MalformedIds() =>
    [
        "r-1",
        "deleted-",
        "deleted-" + new string('a', 63),
        "deleted-" + new string('a', 65),
        "deleted-" + new string('A', 64),
        "deleted-" + new string('g', 64),
        "DELETED-" + new string('a', 64),
        "deleted-" + new string('a', 64) + "%0A",
        "%20deleted-" + new string('a', 64),
        "deleted-" + new string('a', 64) + "-body",
        "deleted-" + new string('a', 64) + "%1B%E2%80%A8",
        "deleted-" + string.Concat(Enumerable.Repeat("%EF%BC%91", 64)),
        "photo-r-1",
        "%27%20OR%201%3D1%20--",
        "%0D%0AFAKE%20LOG%20LINE",
        new string('x', 4_000),
    ];

    [Theory]
    [MemberData(nameof(MalformedIds))]
    public async Task A_malformed_id_never_reaches_the_store(string id)
    {
        var kept = _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "kept"), Now);

        await AssertError(await Restore(_api, id), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertNoContent(await _api.Client.DeleteAsync($"{List}/{id}"));

        Assert.Equal(0, _api.DeletedStore.CallsOf(InMemoryDeletedRecipeStore.Find));
        Assert.Equal(0, _api.DeletedStore.CallsOf(InMemoryDeletedRecipeStore.Remove));
        Assert.Equal([kept], _api.DeletedStore.KeptIds);
        Assert.Single(_api.Repository.All);
        Assert.DoesNotContain(_api.Logs.GetSnapshot(), r => r.Message.Contains("FAKE", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("text/plain")]
    [InlineData("application/x-www-form-urlencoded")]
    [InlineData("application/jsonp")]
    public async Task A_restore_not_declared_as_json_is_415_and_restores_nothing(string type)
    {
        var id = await DeleteWithUndo(_api);

        var response = await _api.Client.PostAsync(RestoreOf(id), Json("{}", type));
        var without = await _api.Client.PostAsync(RestoreOf(id), null);

        await AssertError(response, HttpStatusCode.UnsupportedMediaType, "Content-Type must be application/json.");
        await AssertError(without, HttpStatusCode.UnsupportedMediaType, "Content-Type must be application/json.");
        Assert.Empty(_api.Repository.All);
    }

    [Fact]
    public async Task A_restore_body_that_is_too_large_or_not_json_is_refused_and_any_other_is_ignored()
    {
        var id = await DeleteWithUndo(_api);

        await AssertError(
            await _api.Client.PostAsync(RestoreOf(id), Json("\"" + new string('x', 1_023) + "\"")),
            HttpStatusCode.RequestEntityTooLarge,
            "Request body is larger than 1024 bytes.");
        foreach (var broken in new[] { "", "{", "{\"a\":\"\\ud83c\"}" })
        {
            await AssertError(await _api.Client.PostAsync(RestoreOf(id), Json(broken)), HttpStatusCode.BadRequest, "Invalid JSON body.");
        }

        Assert.Empty(_api.Repository.All);

        // What it says changes nothing: whose recipe and which one come from the sign-in and the path.
        var body = await BodyOf(await _api.Client.PostAsync(
            RestoreOf(id), Json($$"""{"userId":"{{Them}}","id":"x","title":"Forged","newId":true}""")));
        Assert.False(body.GetProperty("newId").GetBoolean());
        var restored = Assert.Single(_api.Repository.All);
        Assert.Equal((Me, "r-1", "Toast"), (restored.UserId, restored.Id, restored.Title));
    }

    public static TheoryData<string[]> IdempotencyKeys() =>
    [
        [],
        [""],
        [UnknownId],
        ["SECRET-KEY-short"],
        ["SECRET-KEY-" + new string('x', 20_000)],
        ["SECRET-KEY\r\nFAKE LOG LINE\0\u001b[31m\u2028"],
        ["SECRET-KEY-0000000001", "SECRET-KEY-0000000002"],
    ];

    /// <summary>
    /// The web app sends a restore again with an <c>Idempotency-Key</c>. A restore is repeatable by itself, so
    /// whatever that holds is not needed, refused, stored or logged. Put straight into the request, because
    /// an HTTP client would not send a line break.
    /// </summary>
    [Theory]
    [MemberData(nameof(IdempotencyKeys))]
    public async Task A_restore_ignores_any_idempotency_key(string[] keys)
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-2", "Soup"));
        string[] ids = [await DeleteWithUndo(_api), await DeleteWithUndo(_api, "r-2")];

        // The same key for two recipes, and each restore twice.
        foreach (var id in ids.Concat(ids))
        {
            var context = await ((TestServer)_api.Services.GetRequiredService<IServer>()).SendAsync(request =>
            {
                request.Request.Method = "POST";
                request.Request.Path = RestoreOf(id);
                request.Request.ContentType = "application/json";
                request.Request.Body = new MemoryStream("{}"u8.ToArray());
                if (keys.Length > 0)
                {
                    request.Request.Headers["Idempotency-Key"] = keys;
                }
            });

            Assert.Equal(StatusCodes.Status200OK, context.Response.StatusCode);
            Assert.False(context.Response.Headers.ContainsKey("Idempotent-Replayed"));
        }

        Assert.Equal(["r-1", "r-2"], _api.Repository.All.Select(r => r.Id).Order());
        Assert.Empty(_api.IdempotencyStore.All);
        var logged = _api.Logs.GetSnapshot()
            .SelectMany(r => (r.StructuredState ?? []).Select(s => s.Value).Append(r.Message).Append(r.Exception?.ToString()))
            .ToList();
        Assert.DoesNotContain(logged, text => text is not null
            && (text.Contains("SECRET-KEY", StringComparison.Ordinal)
                || text.Contains("FAKE", StringComparison.Ordinal)
                || text.Contains(UnknownId, StringComparison.Ordinal)));
    }

    // ---- DELETE /api/deleted-recipes/{id} and DELETE /api/deleted-recipes

    [Fact]
    public async Task Delete_forever_removes_one_and_is_204_again_when_it_is_gone()
    {
        var first = _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "a"), Now);
        var second = _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "b"), Now);
        var theirs = _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Them, "c"), Now);

        await AssertNoContent(await _api.Client.DeleteAsync($"{List}/{first}"));
        await AssertNoContent(await _api.Client.DeleteAsync($"{List}/{first}"));
        await AssertNoContent(await _api.Client.DeleteAsync($"{List}/{theirs}"));

        Assert.Equal([second, theirs], _api.DeletedStore.KeptIds);
        await AssertError(await Restore(_api, first), HttpStatusCode.NotFound, "Recipe not found.");
    }

    [Fact]
    public async Task Empty_removes_all_of_the_users_and_nobody_elses()
    {
        _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "a"), Now);
        _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "b"), Now.AddDays(-40));
        var theirs = _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Them, "c"), Now);

        await AssertNoContent(await Empty(_api));
        await AssertNoContent(await Empty(_api));

        Assert.Equal([theirs], _api.DeletedStore.KeptIds);
        Assert.Equal(1, _api.DeletedStore.Count);
        Assert.Single(_api.Repository.All);
    }

    /// <summary>
    /// A "delete this one" whose ID is empty or a dot arrives here, the dots because clients shorten such a
    /// path. It must not be final for everything that is kept.
    /// </summary>
    [Theory]
    [InlineData("")]
    [InlineData("/")]
    [InlineData("/.")]
    [InlineData("/%2E")]
    [InlineData("", "")]
    [InlineData("", "yes")]
    [InlineData("", "DELETE-CHOSEN-DATA")]
    [InlineData("", "delete-all-my-recipes")]
    [InlineData("", "delete-chosen-data", "delete-chosen-data")]
    [InlineData("/", "true")]
    public async Task Empty_without_exactly_the_confirmation_is_400_and_deletes_nothing(string end, params string[] confirm)
    {
        string[] kept =
        [
            _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "a"), Now),
            _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "b"), Now),
            _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "c"), Now),
        ];

        await AssertError(
            await Empty(_api, List + end, confirm),
            HttpStatusCode.BadRequest,
            "To delete the chosen data, send the header X-Confirm-Delete-All: delete-chosen-data.");

        Assert.Equal(kept, _api.DeletedStore.KeptIds);
        Assert.Equal(0, _api.DeletedStore.CallsOf(InMemoryDeletedRecipeStore.RemoveAll));
    }

    [Fact]
    public async Task A_browser_may_send_the_confirmation_of_empty()
    {
        using var api = TestApi.HostSettings("Production", ("Cors:AllowedOrigins:0", "https://app.example.com"));
        using var preflight = new HttpRequestMessage(HttpMethod.Options, List);
        preflight.Headers.Add("Origin", "https://app.example.com");
        preflight.Headers.Add("Access-Control-Request-Method", "DELETE");
        preflight.Headers.Add("Access-Control-Request-Headers", "authorization,x-confirm-delete-all");

        var allowed = await api.Client.SendAsync(preflight);

        Assert.Equal("https://app.example.com", Assert.Single(allowed.Headers.GetValues("Access-Control-Allow-Origin")));
        Assert.Contains("DELETE", string.Join(",", allowed.Headers.GetValues("Access-Control-Allow-Methods")), StringComparison.Ordinal);
        Assert.Contains(
            "X-Confirm-Delete-All", string.Join(",", allowed.Headers.GetValues("Access-Control-Allow-Headers")), StringComparison.OrdinalIgnoreCase);
    }

    // ---- Who may, how often, and when the store is down

    [Fact]
    public async Task Another_signed_in_user_sees_restores_and_erases_nothing()
    {
        using var api = new PublishingApi();
        var deleted = await BodyOf(await api.Send(HttpMethod.Delete, "/api/recipes/r-1?undo=true", PublishingApi.Owner));
        var id = deleted.GetProperty("deletedId").GetString()!;

        var theirList = await BodyOf(await api.Get(List, PublishingApi.Other));
        Assert.Equal(0, theirList.GetProperty("recipes").GetArrayLength());
        await PublishingApi.AssertError(
            await api.Send(HttpMethod.Post, RestoreOf(id), PublishingApi.Other, Json()), HttpStatusCode.NotFound, "Recipe not found.");
        await AssertNoContent(await api.Send(HttpMethod.Delete, $"{List}/{id}", PublishingApi.Other));
        await AssertNoContent(await api.Send(
            HttpMethod.Delete, List, PublishingApi.Other, headers: h => h.Add("X-Confirm-Delete-All", "delete-chosen-data")));

        Assert.Empty(api.Api.Repository.All);
        Assert.Equal([id], api.Api.DeletedStore.KeptIds);
        await BodyOf(await api.Send(HttpMethod.Post, RestoreOf(id), PublishingApi.Owner, Json()));
        Assert.Equal([(PublishingApi.Owner, "r-1")], api.Api.Repository.All.Select(r => (r.UserId, r.Id)));
    }

    [Fact]
    public async Task Anonymous_callers_get_the_401_whatever_they_send()
    {
        using var api = TestApi.Create("Production");
        var id = api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "a"), DateTimeOffset.UtcNow);

        HttpResponseMessage[] responses =
        [
            await api.Client.GetAsync(List),
            await Restore(api, id),
            await api.Client.PostAsync(RestoreOf(id), Json("x", "text/plain")),
            await api.Client.DeleteAsync($"{List}/{id}"),
            await Empty(api),
        ];

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode));
        Assert.Equal([id], api.DeletedStore.KeptIds);
    }

    [Fact]
    public async Task Restore_has_the_limit_for_photos_and_empty_the_one_for_imports()
    {
        using var api = TestApi.LocalDev(("RateLimiting:PhotosPerMinute", "1"), ("RateLimiting:ImportsPerMinute", "1"));

        Assert.Equal(HttpStatusCode.NotFound, (await Restore(api, UnknownId)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Restore(api, UnknownId)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await Empty(api)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Empty(api)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await api.Client.GetAsync(List)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await api.Client.DeleteAsync($"{List}/{UnknownId}")).StatusCode);
    }

    [Theory]
    [InlineData(RecipeStoreFailureKind.Throttled, HttpStatusCode.TooManyRequests)]
    [InlineData(RecipeStoreFailureKind.Unavailable, HttpStatusCode.ServiceUnavailable)]
    public async Task A_busy_store_is_a_429_or_503_and_nothing_changes(RecipeStoreFailureKind kind, HttpStatusCode status)
    {
        var id = _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "kept"), Now);
        _api.DeletedStore.Before = _ => throw new RecipeStoreException(kind, null, null, new TimeoutException("SECRET-CAUSE"));

        HttpResponseMessage[] responses =
        [
            await _api.Client.DeleteAsync("/api/recipes/r-1?undo=true"),
            await _api.Client.GetAsync(List),
            await Restore(_api, id),
            await _api.Client.DeleteAsync($"{List}/{id}"),
            await Empty(_api),
        ];

        foreach (var response in responses)
        {
            Assert.Equal(["error"], Names(await BodyOf(response, status)));
            Assert.DoesNotContain("SECRET", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        }

        Assert.Equal(["r-1"], _api.Repository.All.Select(r => r.Id));
        Assert.Equal([id], _api.DeletedStore.KeptIds);
    }

    // ---- Logs

    [Fact]
    public async Task No_log_line_holds_a_title_a_recipe_id_or_the_user()
    {
        _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "SECRET-RECIPE-ID", "SECRET-TITLE"));

        var id = await DeleteWithUndo(_api, "SECRET-RECIPE-ID");
        await BodyOf(await _api.Client.GetAsync(List));
        await BodyOf(await Restore(_api, id));
        await AssertNoContent(await _api.Client.DeleteAsync($"{List}/{await DeleteWithUndo(_api, "SECRET-RECIPE-ID")}"));
        await AssertNoContent(await Empty(_api));

        var messages = _api.Logs.GetSnapshot().Select(r => r.Message).ToList();
        Assert.Single(messages, m => m.StartsWith("Restored 1 deleted recipe (trace ", StringComparison.Ordinal));
        Assert.Single(messages, m => m.StartsWith("Deleted at most 1 kept recipe for good (trace ", StringComparison.Ordinal));
        Assert.Single(messages, m => m.StartsWith("Deleted all kept recipes of the signed-in user for good (trace ", StringComparison.Ordinal));
        Assert.DoesNotContain(messages, m => m.Contains("SECRET", StringComparison.Ordinal)
            || m.Contains(Me, StringComparison.Ordinal)
            || m.Contains(id, StringComparison.Ordinal));
    }

    // ---- DELETE /api/me/data

    [Theory]
    [InlineData("", "delete-all-my-recipes", "true")]
    [InlineData("", "delete-all-my-recipes", "false")]
    [InlineData("?parts=recipes", "delete-chosen-data", "true")]
    [InlineData("?parts=recipes,mealPlan", "delete-chosen-data", "false")]
    public async Task Delete_my_data_erases_the_kept_recipes_too_and_counts_recipes_only(string query, string confirm, string enabled)
    {
        using var api = TestApi.LocalDev(("DeletedRecipes:Enabled", enabled));
        api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1"));
        var mine = api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "a"), DateTimeOffset.UtcNow);
        var theirs = api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Them, "b"), DateTimeOffset.UtcNow);

        var body = await BodyOf(await DeleteMyData(api, query, confirm));

        Assert.Equal(1, body.GetProperty("deletedCount").GetInt32());
        Assert.Equal([theirs], api.DeletedStore.KeptIds);
        Assert.Equal(HttpStatusCode.NotFound, (await Restore(api, mine)).StatusCode);
        Assert.Equal(2, api.DeletedStore.CallsOf(InMemoryDeletedRecipeStore.RemoveAll));
    }

    [Theory]
    [InlineData("?parts=mealPlan", "delete-chosen-data", HttpStatusCode.OK)]
    [InlineData("?parts=shoppingList", "delete-chosen-data", HttpStatusCode.OK)]
    [InlineData("?parts=everything", "delete-chosen-data", HttpStatusCode.BadRequest)]
    [InlineData("", "yes", HttpStatusCode.BadRequest)]
    public async Task Delete_my_data_without_the_recipes_leaves_the_kept_ones(string query, string confirm, HttpStatusCode status)
    {
        var id = _api.DeletedStore.Add(InMemoryRecipeRepository.Sample(Me, "a"), Now);

        Assert.Equal(status, (await DeleteMyData(_api, query, confirm)).StatusCode);

        Assert.Equal([id], _api.DeletedStore.KeptIds);
        Assert.Equal(0, _api.DeletedStore.CallsOf(InMemoryDeletedRecipeStore.RemoveAll));
    }

    // ---- The app's own registrations

    [Fact]
    public async Task Over_the_local_file_a_deleted_recipe_and_its_photo_come_back_after_a_restart()
    {
        var folder = Directory.CreateTempSubdirectory("rv-deleted-api-").FullName;
        try
        {
            var file = Path.Combine(folder, "recipes.json");
            string recipeId;
            string deletedId;
            using (var api = TestApi.LocalDevOverLocalFile(file))
            {
                var created = await api.Client.PostAsync("/api/recipes", Json("{\"title\":\"Chili\"}"));
                recipeId = (await BodyOf(created, HttpStatusCode.Created)).GetProperty("id").GetString()!;
                await SavePhoto(api, recipeId);
                deletedId = await DeleteWithUndo(api, recipeId);
            }

            using (var api = TestApi.LocalDevOverLocalFile(file))
            {
                var listed = (await BodyOf(await api.Client.GetAsync(List))).GetProperty("recipes");
                Assert.Equal([deletedId], listed.EnumerateArray().Select(r => r.GetProperty("deletedId").GetString()));
                Assert.Equal(recipeId, (await BodyOf(await Restore(api, deletedId))).GetProperty("recipe").GetProperty("id").GetString());
                Assert.Equal(TestJpeg.Make(), await api.Client.GetByteArrayAsync($"/api/recipes/{recipeId}/photo"));
            }
        }
        finally
        {
            Directory.Delete(folder, recursive: true);
        }
    }
}
