using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Domain.Recipes;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// A numeric field sent as "NaN", "Infinity", "-Infinity" or "1e999" (or 1e999 as a JSON number)
/// is treated like any other unusable number: the field keeps its default, with or without an
/// Idempotency-Key. Before the fix the keyed path answered 500, because the request hash's JSON
/// serializer throws on a non-finite double.
/// </summary>
public sealed class NonFiniteNumberTests : IDisposable
{
    private readonly TestApi _api = TestApi.LocalDev();
    private int _keys;

    public void Dispose() => _api.Dispose();

    public static TheoryData<string, bool> Values()
    {
        var data = new TheoryData<string, bool>();
        foreach (var value in new[] { "\"NaN\"", "\"Infinity\"", "\"-Infinity\"", "\"1e999\"", "\"-1e999\"", "1e999", "-1e999" })
        {
            data.Add(value, false);
            data.Add(value, true);
        }

        return data;
    }

    private Task<HttpResponseMessage> PostAsync(string url, string json, bool keyed)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };
        if (keyed)
        {
            request.Headers.Add("Idempotency-Key", $"non-finite-key-{Interlocked.Increment(ref _keys):D6}");
        }

        return _api.Client.SendAsync(request);
    }

    private static void AssertDefaults(JsonElement recipe)
    {
        Assert.Equal(RecipeRules.PrepTime.Default, recipe.GetProperty("prepTime").GetInt32());
        Assert.Equal(RecipeRules.CookTime.Default, recipe.GetProperty("cookTime").GetInt32());
        Assert.Equal(RecipeRules.Servings.Default, recipe.GetProperty("servings").GetInt32());
        Assert.Equal(RecipeRules.Rating.Default, recipe.GetProperty("rating").GetInt32());
    }

    private static string Fields(string value) =>
        $"\"prepTime\":{value},\"cookTime\":{value},\"servings\":{value},\"rating\":{value}";

    [Theory]
    [MemberData(nameof(Values))]
    public async Task A_create_with_a_non_finite_number_keeps_the_default(string value, bool keyed)
    {
        var response = await PostAsync("/api/recipes", $"{{\"title\":\"Soup\",{Fields(value)}}}", keyed);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        AssertDefaults(await response.Content.ReadFromJsonAsync<JsonElement>());
        Assert.Empty(_api.ErrorLogs());
    }

    [Theory]
    [MemberData(nameof(Values))]
    public async Task An_import_with_a_non_finite_number_keeps_the_default(string value, bool keyed)
    {
        var response = await PostAsync("/api/recipes/import", $"[{{\"title\":\"Soup\",{Fields(value)}}}]", keyed);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        AssertDefaults(Assert.Single(body.GetProperty("recipes").EnumerateArray()));
        Assert.Empty(_api.ErrorLogs());
    }

    [Fact]
    public async Task An_update_with_a_non_finite_number_keeps_the_stored_value()
    {
        var created = await (await PostAsync("/api/recipes", "{\"title\":\"Soup\",\"prepTime\":25}", keyed: false))
            .Content.ReadFromJsonAsync<JsonElement>();
        var id = created.GetProperty("id").GetString();

        var response = await _api.Client.PutAsync(
            $"/api/recipes/{id}",
            new StringContent("{\"prepTime\":\"NaN\"}", Encoding.UTF8, "application/json"));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(25, (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("prepTime").GetInt32());
    }
}
