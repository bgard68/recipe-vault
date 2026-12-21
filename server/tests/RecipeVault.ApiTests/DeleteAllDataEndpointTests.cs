using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using RecipeVault.Application.Idempotency;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// <c>DELETE /api/me/data</c> with <c>X-Confirm-Delete-All: delete-all-my-recipes</c>: every
/// recipe and Idempotency-Key record of the signed-in user, nothing else, safe to repeat.
/// </summary>
public sealed class DeleteAllDataEndpointTests
{
    private const string Me = "local-dev-user";
    private const string ConfirmHeader = "X-Confirm-Delete-All";
    private const string ConfirmValue = "delete-all-my-recipes";
    private const string ConfirmMessage =
        "To delete all your recipes, send the header X-Confirm-Delete-All: delete-all-my-recipes.";

    private static HttpRequestMessage DeleteAll(params string[] confirm)
    {
        var request = new HttpRequestMessage(HttpMethod.Delete, "/api/me/data");
        if (confirm.Length > 0)
        {
            request.Headers.TryAddWithoutValidation(ConfirmHeader, confirm);
        }

        return request;
    }

    private static IdempotencyRecord KeyRecord(string userId, string key) => new(
        IdempotencyKey.RecordId(userId, IdempotentOperation.Import, key),
        userId,
        "import",
        "hash",
        IdempotencyRecord.Completed,
        DateTimeOffset.UtcNow,
        DateTimeOffset.UtcNow,
        201,
        []);

    private static async Task<int> DeletedCount(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["deletedCount"], body.EnumerateObject().Select(p => p.Name));
        return body.GetProperty("deletedCount").GetInt32();
    }

    [Theory]
    [InlineData()]
    [InlineData("yes")]
    [InlineData("DELETE-ALL-MY-RECIPES")]
    [InlineData(" delete-all-my-recipes")]
    [InlineData("delete-all-my-recipes", "delete-all-my-recipes")]
    public async Task Without_the_exact_confirmation_header_it_is_400_and_deletes_nothing(params string[] confirm)
    {
        using var api = TestApi.LocalDev();
        api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "a", "Alpha"));
        api.IdempotencyStore.Put(KeyRecord(Me, "key-0000000001"));

        var response = await api.Client.SendAsync(DeleteAll(confirm));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(ConfirmMessage, body.GetProperty("error").GetString());
        Assert.Single(api.Repository.All);
        Assert.Single(api.IdempotencyStore.All);
    }

    [Fact]
    public async Task It_deletes_the_users_recipes_and_key_records_only_and_a_repeat_returns_0()
    {
        using var api = TestApi.LocalDev();
        api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "a", "Alpha"));
        api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "b", "Beta"));
        api.Repository.Add(InMemoryRecipeRepository.Sample("someone-else", "c", "Theirs"));
        api.IdempotencyStore.Put(KeyRecord(Me, "key-0000000001"));
        api.IdempotencyStore.Put(KeyRecord("someone-else", "key-0000000002"));

        Assert.Equal(2, await DeletedCount(await api.Client.SendAsync(DeleteAll(ConfirmValue))));

        Assert.Equal(["c"], api.Repository.All.Select(r => r.Id));
        Assert.Equal(["someone-else"], api.IdempotencyStore.All.Select(r => r.UserId));
        var list = await api.Client.GetFromJsonAsync<JsonElement>("/api/recipes");
        Assert.Empty(list.GetProperty("recipes").EnumerateArray());

        Assert.Equal(0, await DeletedCount(await api.Client.SendAsync(DeleteAll(ConfirmValue))));
        Assert.Equal(["c"], api.Repository.All.Select(r => r.Id));
    }

    [Fact]
    public async Task The_samples_do_not_come_back_after_everything_is_deleted()
    {
        using var api = TestApi.LocalDev();
        api.Samples.Originals = [InMemoryRecipeRepository.Sample("template", "seed-1", "Sample")];
        var first = await api.Client.GetFromJsonAsync<JsonElement>("/api/recipes");
        Assert.Single(first.GetProperty("recipes").EnumerateArray());

        Assert.Equal(1, await DeletedCount(await api.Client.SendAsync(DeleteAll(ConfirmValue))));

        var after = await api.Client.GetFromJsonAsync<JsonElement>("/api/recipes");
        Assert.Empty(after.GetProperty("recipes").EnumerateArray());
    }

    [Fact]
    public async Task Each_user_deletes_only_their_own_data()
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntra(tenant);
        api.Repository.Add(InMemoryRecipeRepository.Sample("user-a", "a-1", "A"));
        api.Repository.Add(InMemoryRecipeRepository.Sample("user-b", "b-1", "B"));
        var request = DeleteAll(ConfirmValue);
        request.Headers.Authorization = new AuthenticationHeaderValue(
            "Bearer",
            tenant.Token(new Dictionary<string, object> { ["oid"] = "user-a", ["name"] = "A" }));

        Assert.Equal(1, await DeletedCount(await api.Client.SendAsync(request)));

        Assert.Equal(["b-1"], api.Repository.All.Select(r => r.Id));
    }

    [Fact]
    public async Task Anonymous_callers_get_401_and_nothing_is_deleted()
    {
        using var api = TestApi.Create("Production");
        api.Repository.Add(InMemoryRecipeRepository.Sample("user-a", "a-1", "A"));

        var response = await api.Client.SendAsync(DeleteAll(ConfirmValue));

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Single(api.Repository.All);
    }

    [Fact]
    public async Task It_shares_the_import_rate_limit()
    {
        using var api = TestApi.LocalDev(("RateLimiting:ImportsPerMinute", "2"));

        Assert.Equal(HttpStatusCode.OK, (await api.Client.SendAsync(DeleteAll(ConfirmValue))).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await api.Client.SendAsync(DeleteAll(ConfirmValue))).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await api.Client.SendAsync(DeleteAll(ConfirmValue))).StatusCode);
    }

    [Fact]
    public async Task The_log_holds_counts_but_no_user_id()
    {
        using var api = TestApi.LocalDev();
        api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "a", "Alpha"));

        await DeletedCount(await api.Client.SendAsync(DeleteAll(ConfirmValue)));

        var entry = Assert.Single(api.Logs.GetSnapshot(), r => r.Message.StartsWith("Deleted all data", StringComparison.Ordinal));
        Assert.DoesNotContain(Me, entry.Message, StringComparison.Ordinal);
        Assert.Contains("1 recipes", entry.Message, StringComparison.Ordinal);
    }
}
