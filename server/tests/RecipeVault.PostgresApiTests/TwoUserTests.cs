using System.Net;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Xunit;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// Alice has one of everything. Somebody else, who knows every id of hers, sends each request that takes one:
/// they learn nothing and not one byte of hers changes.
/// </summary>
public sealed class TwoUserTests : IAsyncLifetime
{
    private const string Publication = """{"inDemo":true,"forNewAccounts":true,"notes":"x","photo":null}""";

    private TestDatabase _database = null!;
    private PostgresApi _api = null!;
    private string _recipe = null!;
    private string _recipeETag = null!;
    private string _deleted = null!;

    public async Task InitializeAsync()
    {
        _database = await TestDatabase.CreateAsync();
        _api = await StartAsync(_database);
        (_recipe, _) = await _api.CreateAsync(Alice);
        using var photo = await _api.SendAsync("PUT", $"/api/recipes/{_recipe}/photo", Alice, photo: Photo());
        _recipeETag = photo.ETag();
        (await _api.SendAsync("POST", $"/api/recipes/{_recipe}/share", Alice)).EnsureSuccessStatusCode();
        var (gone, _) = await _api.CreateAsync(Alice, "SECRET-GONE");
        using var deleted = await _api.SendAsync("DELETE", $"/api/recipes/{gone}?undo=true", Alice);
        _deleted = (await deleted.JsonAsync()).Text("deletedId");
        (await _api.SendAsync("PUT", "/api/meal-plan", Alice, Plan, ifMatch: "\"none\"")).EnsureSuccessStatusCode();
        (await _api.SendAsync("PUT", "/api/shopping-list", Alice, Shopping, ifMatch: "\"none\"")).EnsureSuccessStatusCode();
    }

    public async Task DisposeAsync()
    {
        _api.AssertLogsTellNothing();
        _api.Dispose();
        await _database.DisposeAsync();
    }

    /// <summary>
    /// A request with an id of Alice's in the place of <c>{id}</c>, and what Bob gets. The owner, who may
    /// publish, gets the same, and 404 for what is only for the owner.
    /// </summary>
    public static TheoryData<string, string, HttpStatusCode> Requests => new()
    {
        { "GET", "/api/recipes/{id}", HttpStatusCode.NotFound },
        { "PUT", "/api/recipes/{id}", HttpStatusCode.NotFound },
        { "DELETE", "/api/recipes/{id}", HttpStatusCode.NotFound },
        { "GET", "/api/recipes/{id}/photo", HttpStatusCode.NotFound },
        { "PUT", "/api/recipes/{id}/photo", HttpStatusCode.NotFound },
        { "DELETE", "/api/recipes/{id}/photo", HttpStatusCode.NotFound },
        { "GET", "/api/recipes/{id}/share", HttpStatusCode.OK },
        { "POST", "/api/recipes/{id}/share", HttpStatusCode.NotFound },
        { "DELETE", "/api/recipes/{id}/share", HttpStatusCode.NoContent },
        { "POST", "/api/deleted-recipes/{id}/restore", HttpStatusCode.NotFound },
        { "DELETE", "/api/deleted-recipes/{id}", HttpStatusCode.NoContent },
        { "PUT", "/api/recipes/{id}/publication", HttpStatusCode.Forbidden },
        { "PUT", "/api/recipes/{id}/publication/places", HttpStatusCode.Forbidden },
        { "DELETE", "/api/recipes/{id}/publication", HttpStatusCode.Forbidden },
    };

    [Theory]
    [MemberData(nameof(Requests))]
    public async Task Somebody_elses_id_is_nobodys(string method, string route, HttpStatusCode expected)
    {
        foreach (var (user, status) in new[] { (Bob, expected), (Owner, OfOwner(method, route, expected)) })
        {
            var hers = await _database.EverythingButAsync(user);
            foreach (var withVersion in new[] { false, true })
            {
                using var response = await _api.SendAsync(
                    method,
                    route.Replace("{id}", route.StartsWith("/api/deleted", StringComparison.Ordinal) ? _deleted : _recipe, StringComparison.Ordinal),
                    user,
                    json: BodyOf(method, route),
                    ifMatch: withVersion ? _recipeETag : null,
                    photo: method == "PUT" && route.EndsWith("/photo", StringComparison.Ordinal) ? Photo(9) : null);

                await response.AssertStatusAsync(status);
                Assert.DoesNotContain("SECRET-", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
                Assert.False(response.Headers.Contains("ETag"));
            }

            Assert.Equal(hers, await _database.EverythingButAsync(user));
            Assert.Equal(0, await _database.CountAsync(user));
        }
    }

    /// <summary>So that a route added later is asked about here too. The photo of a public recipe is for everybody.</summary>
    [Fact]
    public void Every_route_that_takes_an_id_is_asked()
    {
        var routes = _api.Services.GetRequiredService<IEnumerable<EndpointDataSource>>()
            .SelectMany(source => source.Endpoints).OfType<RouteEndpoint>()
            .Where(endpoint => endpoint.RoutePattern.Parameters.Count > 0)
            .SelectMany(endpoint => endpoint.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods
                .Select(method => $"{method} {endpoint.RoutePattern.RawText}"))
            .Order(StringComparer.Ordinal);

        Assert.Equal(
            Requests.Select(row => $"{row[0]} {row[1]}").Append("GET /api/public/photos/{hash}").Order(StringComparer.Ordinal),
            routes);
    }

    /// <summary>The requests that take no id, by everybody: each sees and changes only what is theirs.</summary>
    [Fact]
    public async Task What_belongs_to_the_user_alone_is_read_and_erased_without_touching_hers()
    {
        var hers = await _database.EverythingButAsync(Bob);

        foreach (var url in new[] { "/api/recipes?q=SECRET", "/api/recipes?limit=50&q=SECRET", "/api/deleted-recipes", "/api/meal-plan", "/api/shopping-list" })
        {
            using var response = await _api.SendAsync("GET", url, Bob);
            await response.AssertStatusAsync(HttpStatusCode.OK);
            var text = (await response.Content.ReadAsStringAsync()).Replace(Bob, "", StringComparison.Ordinal).Replace("SECRET-NAME", "", StringComparison.Ordinal);
            Assert.DoesNotContain("SECRET", text, StringComparison.Ordinal);
        }

        // A page token is of use to nobody but the one who got it.
        await _api.CreateAsync(Alice, "SECRET-TWO");
        hers = await _database.EverythingButAsync(Bob);
        var token = (await _api.GetAsync("/api/recipes?limit=1", Alice)).Text("continuationToken");
        using var stolen = await _api.SendAsync("GET", $"/api/recipes?limit=1&continuation={Uri.EscapeDataString(token)}", Bob);
        await stolen.AssertStatusAsync(HttpStatusCode.BadRequest);
        hers = await _database.EverythingButAsync(Bob);

        (await _api.SendAsync("DELETE", "/api/shares", Bob)).EnsureSuccessStatusCode();
        (await _api.SendAsync("DELETE", "/api/deleted-recipes", Bob, confirm: DeleteChosen)).EnsureSuccessStatusCode();
        (await _api.SendAsync("DELETE", "/api/me/data?parts=recipes,mealPlan,shoppingList", Bob, confirm: DeleteChosen)).EnsureSuccessStatusCode();
        (await _api.SendAsync("POST", "/api/recipes/samples/restore", Bob, """{"mode":"reset"}""")).EnsureSuccessStatusCode();

        Assert.Equal(hers, await _database.EverythingButAsync(Bob));
    }

    /// <summary>The owner may name any recipe as the one that stands for the app's own, but not get at hers by it.</summary>
    [Fact]
    public async Task Somebody_elses_recipe_cannot_stand_for_one_of_the_apps()
    {
        var hers = await _database.EverythingButAsync(Owner);

        using var linked = await _api.SendAsync(
            "PUT", "/api/publications/built-ins", Owner, $$"""{"changes":[{"builtInId":"seed-shakshuka","recipeId":"{{_recipe}}"}]}""");

        await linked.AssertStatusAsync(HttpStatusCode.NotFound);
        Assert.Equal(hers, await _database.EverythingButAsync(Owner));
    }

    private static HttpStatusCode OfOwner(string method, string route, HttpStatusCode ofBob) =>
        ofBob != HttpStatusCode.Forbidden ? ofBob : method == "DELETE" ? HttpStatusCode.NoContent : HttpStatusCode.NotFound;

    private static string? BodyOf(string method, string route) => (method, route) switch
    {
        ("PUT", "/api/recipes/{id}") => """{"title":"Taken"}""",
        ("PUT", "/api/recipes/{id}/publication") => Publication,
        ("PUT", "/api/recipes/{id}/publication/places") => """{"inDemo":true,"forNewAccounts":true}""",
        ("POST", "/api/deleted-recipes/{id}/restore") => "{}",
        _ => null,
    };
}
