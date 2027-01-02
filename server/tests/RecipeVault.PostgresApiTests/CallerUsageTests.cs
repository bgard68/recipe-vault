using System.Diagnostics;
using System.Net;
using System.Text.Json;
using Npgsql;
using RecipeVault.Infrastructure.PostgresUsage;
using Xunit;
using Xunit.Abstractions;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// That one user cannot use up the day for everybody, and that what the real driver reads is counted for the
/// user who asked for it, whoever has the connection next.
/// </summary>
[Collection(MeasuredCollection.Name)]
public sealed class CallerUsageTests(ITestOutputHelper output)
{
    private const int Megabyte = 1_000_000;
    private const string NothingFound = "/api/recipes?q=zzzz-nothing-has-this";

    private static async Task FillAsync(PostgresApi api, string user, int recipes, int letters = 95_000, int atOnce = 10)
    {
        foreach (var some in Enumerable.Range(0, recipes).Chunk(atOnce))
        {
            var body = JsonSerializer.Serialize(new
            {
                recipes = some.Select(i => new { title = $"Recipe {i}", notes = new string('n', letters) }),
            });
            using var saved = await api.SendAsync("POST", "/api/recipes/import", user, body);
            Assert.True(saved.IsSuccessStatusCode, $"{saved.StatusCode}");
        }
    }

    private static async Task ReleaseAsync(IAsyncDisposable hold, TimeSpan after)
    {
        await using (hold)
        {
            await Task.Delay(after);
        }
    }

    private static async Task<HttpStatusCode> StatusAsync(PostgresApi api, string url, string user)
    {
        using var response = await api.SendAsync("GET", url, user);
        return response.StatusCode;
    }

    /// <summary>The attack of the review: searches that find nothing, each of which reads the whole account of almost 20 MB.</summary>
    [Fact]
    public async Task Searches_as_fast_as_possible_shut_out_only_the_one_who_sends_them()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);
        var (bobs, _) = await api.CreateAsync(Bob);
        (await api.SendAsync("PUT", $"/api/recipes/{bobs}/photo", Bob, photo: Photo(3, 60_000))).EnsureSuccessStatusCode();
        await FillAsync(api, Alice, 200);
        var (single, _) = await api.CreateAsync(Alice, "One more");
        var read = 0L;
        using var meter = new PostgresTrafficMeter(bytes => Interlocked.Add(ref read, bytes));

        var answers = new List<HttpStatusCode>();
        for (var i = 0; i < 5; i++)
        {
            answers.AddRange(await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => StatusAsync(api, NothingFound, Alice))));
        }

        output.WriteLine($"{answers.Count(a => a == HttpStatusCode.OK)} of 20 searches answered, {Interlocked.Read(ref read)} bytes read");
        Assert.Equal([HttpStatusCode.OK, HttpStatusCode.TooManyRequests], answers.Distinct().Order());
        Assert.InRange(Interlocked.Read(ref read), 30L * Megabyte, 71L * Megabyte);

        foreach (var url in new[] { "/api/recipes", "/api/recipes?limit=100", $"/api/recipes/{single}", $"/api/recipes/{single}/photo", "/api/deleted-recipes" })
        {
            using var refused = await api.SendAsync("GET", url, Alice);
            await refused.AssertStatusAsync(HttpStatusCode.TooManyRequests);
            Assert.InRange(refused.Headers.RetryAfter!.Delta!.Value, TimeSpan.FromSeconds(1), TimeSpan.FromDays(1));
        }

        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, "/api/recipes", Bob));
        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, $"/api/recipes/{bobs}/photo", Bob));
        Assert.Equal("ok", (await api.GetAsync("/api/health")).Text("status"));

        // Alice can still save, delete, and take all her data away.
        var (other, _) = await api.CreateAsync(Alice);
        (await api.SendAsync("DELETE", $"/api/recipes/{other}", Alice)).EnsureSuccessStatusCode();
        (await api.SendAsync("DELETE", "/api/me/data", Alice, confirm: DeleteRecipes)).EnsureSuccessStatusCode();
        api.AssertLogsTellNothing();
    }

    /// <summary>Small changes of a large recipe, each of which reads it twice, as fast as they can be sent.</summary>
    [Fact]
    public async Task Saves_as_fast_as_possible_shut_out_only_the_one_who_sends_them()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);
        var (bobs, _) = await api.CreateAsync(Bob);
        (await api.SendAsync("PUT", $"/api/recipes/{bobs}/photo", Bob, photo: Photo(3, 60_000))).EnsureSuccessStatusCode();
        var (large, _) = await api.CreateAsync(Alice);
        using (var grown = await api.SendAsync("PUT", $"/api/recipes/{large}", Alice, JsonSerializer.Serialize(new
        {
            title = "Large",
            notes = new string('n', 100_000),
            instructions = Enumerable.Repeat(new string('s', 2000), 100),
            ingredients = Enumerable.Range(0, 200).Select(i => new { name = new string('i', 300), amount = new string('a', 300), unit = new string('u', 300) }),
        })))
        {
            await grown.AssertStatusAsync(HttpStatusCode.OK);
        }

        await api.SendAsync("POST", $"/api/recipes/{large}/share", Alice);
        var read = 0L;
        using var meter = new PostgresTrafficMeter(bytes => Interlocked.Add(ref read, bytes));
        var answers = new List<HttpStatusCode>();
        for (var i = 0; i < 12; i++)
        {
            answers.AddRange(await Task.WhenAll(Enumerable.Range(0, 8).Select(async _ =>
            {
                using var saved = await api.SendAsync("PUT", $"/api/recipes/{large}", Alice, """{"title":"Large","favorite":true}""");
                return saved.StatusCode;
            })));
        }

        output.WriteLine(
            $"{answers.Count(a => a == HttpStatusCode.OK)} of {answers.Count} saves done, {answers.Count(a => a == HttpStatusCode.TooManyRequests)} refused, {Interlocked.Read(ref read)} bytes read");
        Assert.Contains(HttpStatusCode.TooManyRequests, answers);
        Assert.InRange(Interlocked.Read(ref read), 50L * Megabyte, 80L * Megabyte);
        using (var refused = await api.SendAsync("POST", "/api/recipes", Alice, """{"title":"One more"}"""))
        {
            await refused.AssertStatusAsync(HttpStatusCode.TooManyRequests);
            Assert.Contains("This was not saved", await refused.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        }

        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, "/api/recipes", Bob));
        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, $"/api/recipes/{bobs}/photo", Bob));
        await api.CreateAsync(Bob);
        (await api.SendAsync("DELETE", $"/api/recipes/{large}/share", Alice)).EnsureSuccessStatusCode();
        (await api.SendAsync("DELETE", $"/api/recipes/{large}", Alice)).EnsureSuccessStatusCode();
        (await api.SendAsync("DELETE", "/api/me/data", Alice, confirm: DeleteRecipes)).EnsureSuccessStatusCode();
        api.AssertLogsTellNothing();
    }

    /// <summary>
    /// The largest account there can be, 1000 recipes and 20 MB, opened in the web app: the list page by page, and at
    /// the same time all that the app sends beside it. For the first five seconds the database gives nobody an answer.
    /// </summary>
    [Fact]
    public async Task The_largest_account_opens_whole_while_the_database_is_slow()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);
        await FillAsync(api, Alice, 990, 19_000, 40);
        var (id, _) = await api.CreateAsync(Alice);
        (await api.SendAsync("PUT", $"/api/recipes/{id}/photo", Alice, photo: Photo(3, 95_000))).EnsureSuccessStatusCode();
        var read = 0L;
        using var meter = new PostgresTrafficMeter(bytes => Interlocked.Add(ref read, bytes));
        string[] beside =
        [
            "/api/meal-plan", "/api/shopping-list", $"/api/recipes/{id}/share", "/api/deleted-recipes",
            .. Enumerable.Repeat($"/api/recipes/{id}/photo", 3), .. Enumerable.Repeat($"/api/recipes/{id}", 10),
        ];

        // The lock is there before the time starts, and the time ends with the last answer. So less than the five
        // seconds means that somebody was answered without waiting, however slow the computer is.
        var hold = await database.HoldReadsAndWritesAsync();
        var time = Stopwatch.StartNew();
        var wakesUp = ReleaseAsync(hold, TimeSpan.FromSeconds(5));
        var others = beside.Select(async url =>
        {
            using var answer = await api.SendAsync("GET", url, Alice);
            await answer.AssertStatusAsync(HttpStatusCode.OK);
        }).ToList();
        var recipes = 0;
        for (string? next = ""; next is not null;)
        {
            var page = await api.GetAsync("/api/recipes?limit=100" + (next.Length == 0 ? "" : "&continuation=" + Uri.EscapeDataString(next)), Alice);
            recipes += page.GetProperty("recipes").GetArrayLength();
            next = page.TryGetProperty("continuationToken", out var token) ? token.GetString() : null;
        }

        await Task.WhenAll(others);
        time.Stop();
        await wakesUp;
        output.WriteLine($"{recipes} recipes and {others.Count} other answers in {time.Elapsed.TotalSeconds:0.0} s, {Interlocked.Read(ref read)} bytes read");
        Assert.InRange(time.Elapsed, TimeSpan.FromSeconds(4), TimeSpan.FromSeconds(30));
        Assert.InRange(recipes, 990, 1000);
        Assert.InRange(Interlocked.Read(ref read), 18L * Megabyte, 25L * Megabyte);
    }

    /// <summary>
    /// Bob's own lists are counted to the byte while five others read at the same time over the same few
    /// connections: he is refused when he has read his share, not sooner, which is theirs, and not later.
    /// </summary>
    [Fact]
    public async Task Bytes_are_counted_for_the_right_user_over_shared_connections()
    {
        await using var database = await TestDatabase.CreateAsync();
        var settings = new NpgsqlConnectionStringBuilder(database.App.ConnectionString) { MaxPoolSize = 3 };
        using var api = Start(settings, ("DatabaseUsage:CallerReadMegabytes", "4"));
        await api.UntilStoreCheckAsync("ok");
        string[] others = [.. Enumerable.Range(0, 5).Select(i => $"SECRET-USER-{i}")];
        await FillAsync(api, Bob, 2);
        foreach (var other in others)
        {
            await FillAsync(api, other, 5);
        }

        // What one of his lists reads, and what he has used so far: measured while nobody else is there.
        var read = 0L;
        using var meter = new PostgresTrafficMeter(bytes => Interlocked.Add(ref read, bytes));
        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, "/api/recipes", Bob));
        var one = Interlocked.Read(ref read);
        var bobsLists = 1;
        using var stop = new CancellationTokenSource();
        var noise = others.SelectMany(other => Enumerable.Range(0, 2).Select(_ => Task.Run(async () =>
        {
            while (!stop.IsCancellationRequested)
            {
                var status = await StatusAsync(api, "/api/recipes", other);
                if (status == HttpStatusCode.TooManyRequests)
                {
                    return;
                }

                Assert.Equal(HttpStatusCode.OK, status);
            }
        }))).ToList();
        while (await StatusAsync(api, "/api/recipes", Bob) is var status && status != HttpStatusCode.TooManyRequests)
        {
            Assert.Equal(HttpStatusCode.OK, status);
            Assert.InRange(++bobsLists, 1, 100);
        }

        await stop.CancelAsync();
        await Task.WhenAll(noise);
        output.WriteLine($"One list of Bob's: {one} bytes; refused after {bobsLists}; {Interlocked.Read(ref read)} bytes read by all");

        // His two imports before were counted too, so one list less than the limit alone allows is right as well.
        var allowed = (int)Math.Ceiling(4.0 * Megabyte / one);
        Assert.InRange(bobsLists, allowed - 1, allowed);
        Assert.True(Interlocked.Read(ref read) > 3 * 4L * Megabyte);
    }

    /// <summary>What each save costs its user, who is refused more of them only after much.</summary>
    [Fact]
    public async Task What_a_save_reads()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);
        var body = JsonSerializer.Serialize(new { title = "Large", notes = new string('n', 60_000) });
        using var created = await api.SendAsync("POST", "/api/recipes", Alice, body);
        var id = (await created.JsonAsync(HttpStatusCode.Created)).Text("id");
        var read = 0L;
        using var meter = new PostgresTrafficMeter(bytes => Interlocked.Add(ref read, bytes));

        for (var i = 0; i < 10; i++)
        {
            (await api.SendAsync("PUT", $"/api/recipes/{id}", Alice, body)).EnsureSuccessStatusCode();
        }

        output.WriteLine($"10 saves of a recipe of 60 kB: {Interlocked.Read(ref read)} bytes read");
        Assert.InRange(Interlocked.Read(ref read), 1, 10 * 150_000);
    }

    /// <summary>The next attempt of the app's own would come a minute after the outage shows, and later ones more and more rarely.</summary>
    [Fact]
    public async Task The_first_request_that_works_ends_the_outage_at_health()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var proxy = new FaultProxy(database.App);
        using var api = Start(proxy.App);
        await api.UntilStoreCheckAsync("ok");
        var (id, _) = await api.CreateAsync(Alice);
        await proxy.StopServerAsync();
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await StatusAsync(api, $"/api/recipes/{id}", Alice));
        await api.UntilStoreCheckAsync("failed");
        Assert.Equal("unavailable", (await api.GetAsync("/api/health")).Text("status"));
        proxy.StartServer();

        var time = Stopwatch.StartNew();
        Assert.Equal(HttpStatusCode.OK, await StatusAsync(api, $"/api/recipes/{id}", Alice));
        await api.UntilStoreCheckAsync("ok");

        output.WriteLine($"{time.Elapsed.TotalSeconds:0.0} s");
        Assert.InRange(time.Elapsed, TimeSpan.Zero, TimeSpan.FromSeconds(20));
    }
}
