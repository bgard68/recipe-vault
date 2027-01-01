using System.Net;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using RecipeVault.Infrastructure.PostgresUsage;
using Xunit;
using Xunit.Abstractions;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// What is read for deletes, and for shared links, of recipes about as large as they can be. Deletes that are
/// never refused must read next to nothing when they are sent again and again, or they end the day for everybody.
/// </summary>
[Collection(MeasuredCollection.Name)]
public sealed class DeleteUsageTests(ITestOutputHelper output)
{
    private const int Megabyte = 1_000_000;
    private const int Repeats = 20;

    /// <summary>For one call that changes nothing. The recipe itself is more than 250 times as much.</summary>
    private const int MostForNothing = 6_000;

    private static async Task<string> CreateLargeAsync(PostgresApi api, string user)
    {
        static string Text(int letters) => new('€', letters);
        var recipe = new
        {
            title = "Large",
            notes = Text(50_000),
            steps = Enumerable.Repeat(Text(2000), 100),
            ingredients = Enumerable.Range(0, 200).Select(_ => new { item = Text(60), amount = Text(60), unit = Text(60) }),
        };

        // Imported, because a new recipe by itself may not be sent this large. It is stored escaped, with six bytes
        // for each of these letters, which is just under the 1.8 MB that one recipe may have.
        var body = JsonSerializer.Serialize(
            new { recipes = new[] { recipe } }, new JsonSerializerOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
        using var saved = await api.SendAsync("POST", "/api/recipes/import", user, body);
        Assert.True(saved.IsSuccessStatusCode, $"{saved.StatusCode}");
        return (await saved.JsonAsync(saved.StatusCode)).GetProperty("recipes")[0].Text("id");
    }

    private static Task<HttpResponseMessage> OpenAsync(PostgresApi api, string token, string address)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/shared")
        {
            Content = new StringContent(JsonSerializer.Serialize(new { token }), Encoding.UTF8, "application/json"),
        };
        request.Headers.Add("X-Forwarded-For", address);
        return api.Client.SendAsync(request);
    }

    private static async Task<HttpStatusCode> StatusAsync(PostgresApi api, string url, string user)
    {
        using var response = await api.SendAsync("GET", url, user);
        return response.StatusCode;
    }

    [Fact]
    public async Task Deletes_that_are_never_refused_read_next_to_nothing_when_they_are_repeated()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);
        var id = await CreateLargeAsync(api, Owner);
        var photo = Photo(3, 60_000);
        (await api.SendAsync("PUT", $"/api/recipes/{id}/photo", Owner, photo: photo)).EnsureSuccessStatusCode();

        // Another one, because what is made public may have 40 KB at most.
        var (open, _) = await api.CreateAsync(Owner);
        using (var published = await api.SendAsync(
            "PUT", $"/api/recipes/{open}/publication", Owner, """{"inDemo":true,"forNewAccounts":false,"notes":null,"photo":null}"""))
        {
            await published.AssertStatusAsync(HttpStatusCode.OK);
        }

        (await api.SendAsync("POST", $"/api/recipes/{id}/share", Owner)).EnsureSuccessStatusCode();
        var read = 0L;
        using var meter = new PostgresTrafficMeter(bytes => Interlocked.Add(ref read, bytes));
        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, $"/api/recipes/{id}", Owner));
        var recipe = Interlocked.Read(ref read);
        output.WriteLine($"the recipe: {recipe} bytes");
        Assert.InRange(recipe, 1_600_000, 1_900_000);

        // While the large recipe is there.
        await RepeatAsync("another version", $"/api/recipes/{id}", 0, HttpStatusCode.PreconditionFailed, ifMatch: "\"another\"");
        await RepeatAsync("another version, to be kept", $"/api/recipes/{id}?undo=true", 0, HttpStatusCode.PreconditionFailed, ifMatch: "\"another\"");
        await RepeatAsync("share", $"/api/recipes/{id}/share", 0, HttpStatusCode.NoContent);
        await RepeatAsync("all shares", "/api/shares", 0, HttpStatusCode.NoContent);
        await RepeatAsync("publication of the large one, which has none", $"/api/recipes/{id}/publication", 0);
        await RepeatAsync("publication", $"/api/recipes/{open}/publication", 40_000);
        await RepeatAsync("chosen data, not the recipes", "/api/me/data?parts=shoppingList", 0, confirm: DeleteChosen);

        // Each that is there is read at most once to be deleted, and its photo.
        await RepeatAsync("recipe", $"/api/recipes/{id}", recipe + 200_000);
        var kept = (await api.GetAsync("/api/deleted-recipes", Owner)).GetProperty("recipes")[0].Text("deletedId");
        await RepeatAsync("kept recipe", $"/api/deleted-recipes/{kept}", 0);
        (await api.SendAsync("DELETE", $"/api/recipes/{await CreateLargeAsync(api, Owner)}", Owner)).EnsureSuccessStatusCode();
        await RepeatAsync("all kept recipes", "/api/deleted-recipes", 0, confirm: DeleteChosen);
        await CreateLargeAsync(api, Owner);
        await CreateLargeAsync(api, Owner);
        await RepeatAsync("all data", "/api/me/data", 0, confirm: DeleteRecipes);
        api.AssertLogsTellNothing();

        async Task RepeatAsync(
            string name, string url, long atFirst, HttpStatusCode? status = null, string? ifMatch = null, string? confirm = null)
        {
            var before = Interlocked.Read(ref read);
            await SendAsync();
            var first = Interlocked.Read(ref read) - before;
            for (var i = 0; i < Repeats; i++)
            {
                await SendAsync(again: true);
            }

            var again = Interlocked.Read(ref read) - before - first;
            output.WriteLine($"{name}: {first} bytes at first, {again / Repeats} each time after");
            Assert.InRange(first, 1, atFirst + (3 * MostForNothing));
            Assert.InRange(again, 0, Repeats * MostForNothing);

            async Task SendAsync(bool again = false)
            {
                using var answer = await api.SendAsync("DELETE", url, Owner, ifMatch: ifMatch, confirm: confirm);
                if (status is { } expected)
                {
                    await answer.AssertStatusAsync(expected);
                }
                else
                {
                    Assert.True(answer.IsSuccessStatusCode || (again && answer.StatusCode == HttpStatusCode.NotFound), $"{name}: {answer.StatusCode}");
                }
            }
        }
    }

    /// <summary>The attack of the review: the recipe has no photo, and the answer is the whole recipe each time.</summary>
    [Fact]
    public async Task Removing_a_photo_that_is_not_there_ends_at_the_limit_of_that_user()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);
        var (bobs, _) = await api.CreateAsync(Bob);
        (await api.SendAsync("PUT", $"/api/recipes/{bobs}/photo", Bob, photo: Photo(3, 60_000))).EnsureSuccessStatusCode();
        var id = await CreateLargeAsync(api, Alice);
        var read = 0L;
        using var meter = new PostgresTrafficMeter(bytes => Interlocked.Add(ref read, bytes));

        var answers = await Task.WhenAll(Enumerable.Range(0, 100).Select(async _ =>
        {
            using var answer = await api.SendAsync("DELETE", $"/api/recipes/{id}/photo", Alice);
            return answer.StatusCode;
        }));

        output.WriteLine($"{answers.Count(a => a == HttpStatusCode.OK)} of 100 answered, {Interlocked.Read(ref read)} bytes read");
        Assert.Contains(HttpStatusCode.TooManyRequests, answers);
        Assert.InRange(Interlocked.Read(ref read), 50L * Megabyte, 80L * Megabyte);
        using (var refused = await api.SendAsync("DELETE", $"/api/recipes/{id}/photo", Alice))
        {
            await refused.AssertStatusAsync(HttpStatusCode.TooManyRequests);
            Assert.Contains("This was not removed", await refused.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        }

        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, "/api/recipes", Bob));
        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, $"/api/recipes/{bobs}/photo", Bob));
        (await api.SendAsync("DELETE", $"/api/recipes/{id}", Alice)).EnsureSuccessStatusCode();
    }

    /// <summary>The other attack of the review, with more addresses and all at once.</summary>
    [Fact]
    public async Task Many_addresses_that_open_one_large_recipe_end_only_shared_links()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);
        var (bobs, _) = await api.CreateAsync(Bob);
        (await api.SendAsync("PUT", $"/api/recipes/{bobs}/photo", Bob, photo: Photo(3, 60_000))).EnsureSuccessStatusCode();
        var id = await CreateLargeAsync(api, Alice);
        using var shared = await api.SendAsync("POST", $"/api/recipes/{id}/share", Alice);
        var token = (await shared.JsonAsync()).Text("token");
        var read = 0L;
        using var meter = new PostgresTrafficMeter(bytes => Interlocked.Add(ref read, bytes));

        var answers = await Task.WhenAll(Enumerable.Range(0, 120).Select(async i =>
        {
            using var answer = await OpenAsync(api, token, $"203.0.113.{i % 8}");
            return answer.StatusCode;
        }));

        output.WriteLine($"{answers.Count(a => a == HttpStatusCode.OK)} of 120 opened, {Interlocked.Read(ref read)} bytes read");
        Assert.Equal([HttpStatusCode.OK, HttpStatusCode.TooManyRequests], answers.Distinct().Order());
        Assert.InRange(Interlocked.Read(ref read), 35L * Megabyte, 42L * Megabyte);
        using (var refused = await OpenAsync(api, token, "203.0.113.99"))
        {
            await refused.AssertStatusAsync(HttpStatusCode.TooManyRequests);
        }

        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, "/api/recipes", Bob));
        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, $"/api/recipes/{bobs}/photo", Bob));
        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, $"/api/recipes/{id}", Alice));
        Assert.Equal("ok", (await api.GetAsync("/api/health")).Text("status"));
    }
}
