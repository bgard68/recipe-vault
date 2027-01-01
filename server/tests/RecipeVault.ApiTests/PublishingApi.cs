using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// An API with several signed-in users, of whom <see cref="Owner"/> may publish. The owner has the
/// recipe <c>r-1</c>, titled "Toast". A user of null is nobody: no sign-in is sent.
/// </summary>
internal sealed class PublishingApi : IDisposable
{
    internal const string Owner = "SECRET-OWNER-ID";
    internal const string Other = "user-2";
    internal const string PublicList = "/api/public/recipes";
    internal const string DemoOnly = """{"inDemo":true,"forNewAccounts":false,"notes":null,"photo":null}""";
    internal const string ForNewAccounts = """{"inDemo":false,"forNewAccounts":true,"notes":null,"photo":null}""";

    private readonly FakeEntraTenant _tenant = new();

    internal PublishingApi(string? owner = Owner, params (string Key, string? Value)[] settings)
    {
        Api = TestApi.WithEntra(_tenant, settings: [("Publishing:OwnerUserId", owner), .. settings]);
        Api.Repository.Add(InMemoryRecipeRepository.Sample(Owner, "r-1"));
    }

    internal TestApi Api { get; }

    internal static string RouteOf(string recipeId = "r-1") => $"/api/recipes/{recipeId}/publication";

    internal static string WithPhoto(string hash) =>
        $$"""{"inDemo":true,"forNewAccounts":false,"notes":null,"photo":"{{hash}}"}""";

    public void Dispose()
    {
        Api.Dispose();
        _tenant.Dispose();
    }

    internal Task<HttpResponseMessage> Send(HttpMethod method, string url, string? user = null, HttpContent? content = null, Action<HttpRequestHeaders>? headers = null)
    {
        var request = new HttpRequestMessage(method, url) { Content = content };
        if (user is not null)
        {
            var token = _tenant.Token(new Dictionary<string, object> { ["oid"] = user, ["name"] = "Test User" });
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        headers?.Invoke(request.Headers);
        return Api.Client.SendAsync(request);
    }

    internal Task<HttpResponseMessage> Get(string url, string? user = null) => Send(HttpMethod.Get, url, user);

    internal Task<HttpResponseMessage> Put(string body, string? user = Owner, string recipeId = "r-1") =>
        Send(HttpMethod.Put, RouteOf(recipeId), user, new StringContent(body, Encoding.UTF8, "application/json"));

    /// <summary>Publishes and gives the answer.</summary>
    internal async Task<JsonElement> Publish(string body = DemoOnly, string recipeId = "r-1")
    {
        var response = await Put(body, recipeId: recipeId);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    /// <summary>Saves the owner's own picture and gives its hash.</summary>
    internal async Task<string> SavePhoto(int number, string recipeId = "r-1")
    {
        var content = new ByteArrayContent(TestJpeg.Make(seed: (byte)(number + 1)));
        content.Headers.ContentType = new MediaTypeHeaderValue("image/jpeg");
        Assert.Equal(HttpStatusCode.OK, (await Send(HttpMethod.Put, $"/api/recipes/{recipeId}/photo", Owner, content)).StatusCode);
        return TestJpeg.Photo(number).Hash;
    }

    internal async Task<List<JsonElement>> PublicRecipes()
    {
        var response = await Get(PublicList);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("recipes").EnumerateArray().ToList();
    }

    internal static string[] Names(JsonElement body) => body.EnumerateObject().Select(p => p.Name).ToArray();

    internal static async Task AssertError(HttpResponseMessage response, HttpStatusCode status, string message)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], Names(body));
        Assert.Equal(message, body.GetProperty("error").GetString());
    }

    internal static Recipe SampleOf(string userId, string id, string title) => InMemoryRecipeRepository.Sample(userId, id, title);
}
