using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>An API with one recipe and sharing on, and the requests the sharing tests make.</summary>
internal static class SharingApi
{
    internal const string Me = "local-dev-user";
    internal const string NotFoundBody = "{\"error\":\"This link does not work. It may have been turned off.\"}";
    internal const string ReportEmail = "report+rv@example.com";
    internal const string Unknown = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

    internal static Recipe Private(string userId, string id = "r-1") => InMemoryRecipeRepository.Sample(userId, id) with
    {
        Notes = "SECRET-NOTES",
        Rating = 5,
        Favorite = true,
        Ingredients = [new Ingredient("SECRET-INGREDIENT-ID", "1", "l", "milk")],
        SourceUrl = "https://example.com/soup",
        ImageUrl = null,
    };

    internal static TestApi Api(params (string Key, string? Value)[] settings)
    {
        var api = settings.Any(s => s.Key == "Sharing:ReportEmail")
            ? TestApi.LocalDev(settings)
            : TestApi.LocalDev([("Sharing:ReportEmail", ReportEmail), .. settings]);
        api.Repository.Add(Private(Me));
        return api;
    }

    internal static async Task<string> TurnOn(TestApi api, string id = "r-1")
    {
        var response = await api.Client.PostAsync($"/api/recipes/{id}/share", null);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["token"], body.EnumerateObject().Select(p => p.Name));
        return body.GetProperty("token").GetString()!;
    }

    internal static Task<HttpResponseMessage> OpenRaw(TestApi api, string body, string? address = null, string type = "application/json")
    {
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/shared")
        {
            Content = new StringContent(body, Encoding.UTF8, type),
        };
        if (address is not null)
        {
            request.Headers.TryAddWithoutValidation("X-Forwarded-For", address);
        }

        return api.Client.SendAsync(request);
    }

    internal static Task<HttpResponseMessage> Open(TestApi api, string token, string? address = null) =>
        OpenRaw(api, JsonSerializer.Serialize(new { token }), address);

    /// <summary>Everything a caller can see of a response except the clock.</summary>
    internal static async Task<string> Fingerprint(HttpResponseMessage response) => string.Join(
        '\n',
        response.Headers.Concat(response.Content.Headers)
            .Where(h => h.Key != "Date")
            .Select(h => $"{h.Key}: {string.Join(',', h.Value)}")
            .Order(StringComparer.Ordinal)
            .Prepend(((int)response.StatusCode).ToString(System.Globalization.CultureInfo.InvariantCulture))
            .Append(await response.Content.ReadAsStringAsync()));

    internal static async Task AssertDead(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal(NotFoundBody, await response.Content.ReadAsStringAsync());
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
    }

    internal static async Task<bool> IsShared(TestApi api, string id = "r-1")
    {
        var body = await api.Client.GetFromJsonAsync<JsonElement>($"/api/recipes/{id}/share");
        Assert.Equal(["shared"], body.EnumerateObject().Select(p => p.Name));
        return body.GetProperty("shared").GetBoolean();
    }
}
