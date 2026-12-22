using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using RecipeVault.Application.Recipes;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// A keyed create or import whose recipes are saved answers 201 even when the store is too busy to
/// mark the key completed; the event is one warning that names neither the user nor the key.
/// </summary>
public sealed class KeyLeftPendingTests
{
    private const string Key = "secret-key-0000000001";

    [Theory]
    [InlineData("/api/recipes", """{"title":"Soup"}""", RecipeStoreFailureKind.Throttled)]
    [InlineData("/api/recipes", """{"title":"Soup"}""", RecipeStoreFailureKind.Unavailable)]
    [InlineData("/api/recipes/import", """[{"title":"Soup"}]""", RecipeStoreFailureKind.Throttled)]
    public async Task A_saved_request_is_201_and_the_pending_key_is_one_warning(string url, string json, RecipeStoreFailureKind kind)
    {
        using var api = TestApi.LocalDev();
        api.IdempotencyStore.FailCompleteWith = new RecipeStoreException(
            kind, TimeSpan.FromSeconds(1), "activity-1", new IOException("detail from the store"));
        using var request = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };
        request.Headers.Add("Idempotency-Key", Key);

        var response = await api.Client.SendAsync(request);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.False(response.Headers.Contains("Idempotent-Replayed"));
        var saved = Assert.Single(api.Repository.All);
        Assert.Contains(saved.Id, (await response.Content.ReadFromJsonAsync<JsonElement>()).GetRawText(), StringComparison.Ordinal);

        Assert.Empty(api.ErrorLogs());
        var warning = Assert.Single(
            api.Logs.GetSnapshot(),
            r => r.Level == LogLevel.Warning && !r.Message.Contains("sign-in bypass", StringComparison.Ordinal));
        Assert.Contains($"POST {url}", warning.Message, StringComparison.Ordinal);
        Assert.Null(warning.Exception);
        foreach (var hidden in new[] { Key, saved.UserId, api.IdempotencyStore.All.Single().Id, "detail from the store" })
        {
            Assert.DoesNotContain(hidden, warning.Message, StringComparison.Ordinal);
            Assert.DoesNotContain(warning.StructuredState ?? [], p => p.Value?.Contains(hidden, StringComparison.Ordinal) == true);
        }
    }
}
