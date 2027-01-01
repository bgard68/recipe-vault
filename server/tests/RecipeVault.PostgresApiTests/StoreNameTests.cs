using System.Net;
using System.Text.Json;
using RecipeVault.ApiTests;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// In the place of the two linked tests that are set aside here (see the project file), because they expect the
/// store to be called "local-file": the same requests with the same assertions, but for that name.
/// </summary>
public sealed class StoreNameTests : IDisposable
{
    private const string Me = "local-dev-user";

    private readonly TestApi _api = TestApi.LocalDev();

    public void Dispose() => _api.Dispose();

    [Fact]
    public async Task Health_reports_status_PostgreSQL_auth_mode_and_whether_signed_in()
    {
        using var response = await _api.Client.GetAsync("/api/health");

        var body = await response.JsonAsync(HttpStatusCode.OK);
        Assert.StartsWith("application/json", response.Content.Headers.ContentType?.ToString(), StringComparison.Ordinal);
        Assert.Equal(["status", "storage", "authMode", "authenticated"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal("ok", body.Text("status"));
        Assert.Equal("postgres", body.Text("storage"));
        Assert.Equal("entra-external-id", body.Text("authMode"));
        Assert.True(body.GetProperty("authenticated").GetBoolean());
    }

    [Fact]
    public async Task A_page_from_PostgreSQL_holds_at_most_limit_recipes_with_a_token_until_the_last()
    {
        for (var i = 1; i <= 5; i++)
        {
            _api.Repository.Add(InMemoryRecipeRepository.Sample(Me, $"r-{i:00}", $"Recipe {i}", updatedAt: $"2025-01-01T00:{i:00}:00.000Z"));
        }

        using var response = await _api.Client.GetAsync("/api/recipes?limit=2");

        var first = await response.JsonAsync(HttpStatusCode.OK);
        Assert.Equal(["r-05", "r-04"], first.GetProperty("recipes").EnumerateArray().Select(r => r.Text("id")));
        Assert.Equal(JsonValueKind.String, first.GetProperty("continuationToken").ValueKind);
        Assert.Equal(Me, first.GetProperty("user").Text("userId"));
        Assert.Equal("postgres", first.Text("storage"));
    }
}
