using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Xunit;
using Xunit.Abstractions;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// A database that is gone, full, busy or slow, and what the web app is told: the same answers as with Cosmos DB
/// (StoreFailureTests and StoreUnreachableTests of RecipeVault.ApiTests), on every kind of route. 503 says when
/// to come back only for pictures, 429 always does, and the body is the API's own error and nothing else.
/// </summary>
public sealed class FailureTests(ITestOutputHelper output) : IAsyncLifetime
{
    private const string Busy = """{"error":"The service is busy. Please try again shortly."}""";
    internal const string Unavailable = """{"error":"The service is temporarily unavailable. Please try again shortly."}""";

    private TestDatabase _database = null!;
    private FaultProxy _proxy = null!;
    private PostgresApi _api = null!;
    private string _recipe = null!;
    private string _deleted = null!;
    private string _link = null!;

    public async Task InitializeAsync()
    {
        _database = await TestDatabase.CreateAsync();
        _proxy = new FaultProxy(_database.App);
        _api = Start(_proxy.App);
        await _api.UntilStoreCheckAsync("ok");
        await _api.GetAsync("/api/recipes", Alice);
        (_recipe, _) = await _api.CreateAsync(Alice);
        (await _api.SendAsync("PUT", $"/api/recipes/{_recipe}/photo", Alice, photo: Photo())).EnsureSuccessStatusCode();
        using var shared = await _api.SendAsync("POST", $"/api/recipes/{_recipe}/share", Alice);
        _link = (await shared.JsonAsync()).Text("token");
        var (gone, _) = await _api.CreateAsync(Alice, "SECRET-GONE");
        using var deleted = await _api.SendAsync("DELETE", $"/api/recipes/{gone}?undo=true", Alice);
        _deleted = (await deleted.JsonAsync()).Text("deletedId");
    }

    public async Task DisposeAsync()
    {
        _api.AssertLogsTellNothing();
        _api.Dispose();
        await _proxy.DisposeAsync();
        await _database.DisposeAsync();
    }

    private (string Name, Func<Task<HttpResponseMessage>> Send)[] Reads =>
    [
        ("list", () => _api.SendAsync("GET", "/api/recipes", Alice)),
        ("page", () => _api.SendAsync("GET", "/api/recipes?limit=2", Alice)),
        ("recipe", () => _api.SendAsync("GET", $"/api/recipes/{_recipe}", Alice)),
        ("photo", () => _api.SendAsync("GET", $"/api/recipes/{_recipe}/photo", Alice)),
        ("is it shared", () => _api.SendAsync("GET", $"/api/recipes/{_recipe}/share", Alice)),
        ("open a link", () => _api.SendAsync("POST", "/api/shared", json: JsonSerializer.Serialize(new { token = _link }))),
        ("meal plan", () => _api.SendAsync("GET", "/api/meal-plan", Alice)),
        ("deleted recipes", () => _api.SendAsync("GET", "/api/deleted-recipes", Alice)),
        ("publications", () => _api.SendAsync("GET", "/api/publications", Owner)),
    ];

    private (string Name, Func<Task<HttpResponseMessage>> Send)[] Writes =>
    [
        ("save", () => _api.SendAsync("POST", "/api/recipes", Alice, RecipeJson("SECRET-NEW"))),
        ("save with a key", () => _api.SendAsync("POST", "/api/recipes", Alice, RecipeJson("SECRET-KEYED"), key: "save-that-is-refused")),
        ("import", () => _api.SendAsync("POST", "/api/recipes/import", Alice, $"[{RecipeJson("SECRET-IMPORTED")}]")),
        ("edit", () => _api.SendAsync("PUT", $"/api/recipes/{_recipe}", Alice, RecipeJson("SECRET-EDITED"))),
        ("delete", () => _api.SendAsync("DELETE", $"/api/recipes/{_recipe}?undo=true", Alice)),
        ("photo saved", () => _api.SendAsync("PUT", $"/api/recipes/{_recipe}/photo", Alice, photo: Photo(7))),
        ("photo removed", () => _api.SendAsync("DELETE", $"/api/recipes/{_recipe}/photo", Alice)),
        ("shopping list", () => _api.SendAsync("PUT", "/api/shopping-list", Alice, Shopping, ifMatch: "\"none\"")),
        ("share", () => _api.SendAsync("POST", $"/api/recipes/{_recipe}/share", Alice)),
        ("restore", () => _api.SendAsync("POST", $"/api/deleted-recipes/{_deleted}/restore", Alice, "{}")),
        ("delete my data", () => _api.SendAsync("DELETE", "/api/me/data?parts=recipes", Alice, confirm: DeleteChosen)),
    ];

    /// <summary>Sends them all at once and checks that each is refused alike, that nothing changed, and that the log says why.</summary>
    private async Task AssertRefusedAsync(
        IEnumerable<(string Name, Func<Task<HttpResponseMessage>> Send)> requests, HttpStatusCode status, string cause, LogLevel level = LogLevel.Warning)
    {
        var before = await _database.EverythingButAsync("nobody");
        var logged = _api.Logs.Count;

        var answers = await Task.WhenAll(requests.Select(async request => (request.Name, Answer: await request.Send())));

        foreach (var (name, answer) in answers)
        {
            await answer.AssertStatusAsync(status);
            Assert.Equal(status == HttpStatusCode.TooManyRequests ? Busy : Unavailable, await answer.Content.ReadAsStringAsync());
            Assert.StartsWith("application/json", answer.Content.Headers.ContentType?.ToString(), StringComparison.Ordinal);
            Assert.Equal("no-store", answer.Headers.CacheControl?.ToString());
            var wait = answer.Headers.TryGetValues("Retry-After", out var values) ? string.Join(',', values) : null;
            Assert.Equal(
                (name, status == HttpStatusCode.TooManyRequests || name.StartsWith("photo", StringComparison.Ordinal) ? "5" : null), (name, wait));
        }

        Assert.Equal(before, await _database.EverythingButAsync("nobody"));
        var entries = _api.Logs.Skip(logged).Where(r => r.Level >= LogLevel.Warning).ToList();
        Assert.Equal(answers.Length, entries.Count);
        Assert.All(entries, entry =>
        {
            Assert.Equal(level, entry.Level);
            Assert.Null(entry.Exception);
            Assert.Contains(cause, entry.Message, StringComparison.Ordinal);
        });
        _api.AssertLogsTellNothing();
    }

    private async Task AssertServedAsync(IEnumerable<(string Name, Func<Task<HttpResponseMessage>> Send)> requests)
    {
        foreach (var (name, send) in requests)
        {
            using var answer = await send();
            Assert.True(answer.IsSuccessStatusCode, $"{name}: {answer.StatusCode} {await answer.Content.ReadAsStringAsync()}");
        }
    }

    [Fact]
    public async Task A_stopped_server_is_a_503_and_the_first_request_after_it_is_back_works()
    {
        await _proxy.StopServerAsync();
        await AssertRefusedAsync([.. Reads, .. Writes], HttpStatusCode.ServiceUnavailable, "cause NpgsqlException");
        using var health = await _api.SendAsync("GET", "/api/health");
        await health.AssertStatusAsync(HttpStatusCode.OK);

        // Read when Alice got her samples, and kept in memory for ten minutes.
        using var demo = await _api.SendAsync("GET", "/api/public/recipes");
        await demo.AssertStatusAsync(HttpStatusCode.OK);

        _proxy.StartServer();
        await AssertServedAsync(Reads);
    }

    /// <summary>The server answers, and lets nobody in. The codes are the server's own, sent in its place.</summary>
    [Theory]
    [InlineData("53300", HttpStatusCode.TooManyRequests)]
    [InlineData("53000", HttpStatusCode.ServiceUnavailable)]
    [InlineData("53200", HttpStatusCode.ServiceUnavailable)]
    [InlineData("57P03", HttpStatusCode.ServiceUnavailable)]
    [InlineData("08006", HttpStatusCode.ServiceUnavailable)]
    public async Task A_server_that_takes_nobody_in_is_busy_or_unavailable(string code, HttpStatusCode status)
    {
        _proxy.RefuseWith(code);
        await AssertRefusedAsync([.. Reads, .. Writes], status, "activity SQLSTATE " + code);

        _proxy.RefuseWith(null);
        await AssertServedAsync(Reads);
    }

    [Fact]
    public async Task Too_many_connections_as_the_server_itself_says_it_is_a_429()
    {
        await _database.RunAsync($"ALTER DATABASE {_database.Name} CONNECTION LIMIT 0");
        await _database.EndConnectionsAsync();
        await AssertRefusedAsync([.. Reads, .. Writes], HttpStatusCode.TooManyRequests, "activity SQLSTATE 53300");

        await _database.RunAsync($"ALTER DATABASE {_database.Name} CONNECTION LIMIT -1");
        await AssertServedAsync(Reads);
    }

    [Fact]
    public async Task A_read_only_database_refuses_every_write_with_a_503_and_still_reads()
    {
        await _database.SetAsync("default_transaction_read_only = on");

        await AssertRefusedAsync(Writes, HttpStatusCode.ServiceUnavailable, "activity SQLSTATE 25006");
        await AssertServedAsync(Reads);
    }

    [Theory]
    [InlineData("lock_timeout", "55P03", HttpStatusCode.TooManyRequests)]
    [InlineData("statement_timeout", "57014", HttpStatusCode.ServiceUnavailable)]
    public async Task A_write_that_waits_longer_than_the_server_allows_is_refused(string setting, string code, HttpStatusCode status)
    {
        await _database.SetAsync($"{setting} = '1s'");
        await using (await _database.HoldWritesAsync())
        {
            await AssertRefusedAsync(Writes, status, "activity SQLSTATE " + code);
            await AssertServedAsync(Reads);
        }

        await AssertServedAsync(Writes.Where(w => w.Name is "save" or "save with a key" or "edit" or "photo saved"));
    }

    /// <summary>As after the database slept or was moved: nobody notices.</summary>
    [Fact]
    public async Task Connections_that_were_cut_while_nobody_used_them_are_replaced_unseen()
    {
        for (var i = 0; i < 3; i++)
        {
            _proxy.CutAll();
            await AssertServedAsync(Reads);
            await _database.EndConnectionsAsync();
            await AssertServedAsync(Writes.Where(w => w.Name is "save" or "edit" or "photo saved"));
        }

        Assert.DoesNotContain(_api.Logs, r => r.Level >= LogLevel.Warning);
    }

    [Fact]
    public async Task A_write_cut_off_while_it_waits_is_done_once_and_cut_off_again_is_a_503()
    {
        Task<HttpResponseMessage> save;
        await using (await _database.HoldWritesAsync())
        {
            save = Save("SECRET-CUT-ONCE");
            await _database.UntilBlockedAsync(1);
            await _database.EndConnectionsAsync();
            await _database.UntilBlockedAsync(1);
        }

        await (await save).AssertStatusAsync(HttpStatusCode.Created);
        Assert.Single(await _api.TitlesAsync(Alice), "SECRET-CUT-ONCE");

        await using (await _database.HoldWritesAsync())
        {
            save = Save("SECRET-CUT-TWICE");
            await _database.UntilBlockedAsync(1);
            await _database.EndConnectionsAsync();
            await _database.UntilBlockedAsync(1);
            await _database.EndConnectionsAsync();
            await (await save).AssertStatusAsync(HttpStatusCode.ServiceUnavailable);
        }

        Assert.DoesNotContain("SECRET-CUT-TWICE", await _api.TitlesAsync(Alice));

        Task<HttpResponseMessage> Save(string title) => Task.Run(() => _api.SendAsync("POST", "/api/recipes", Alice, RecipeJson(title)));
    }

    /// <summary>
    /// The worst moment: the database has committed and the app never hears it. A save with a key makes three
    /// commits (the key is claimed, the recipe saved, the key completed); whichever it is, sending the request
    /// again never saves a second recipe.
    /// </summary>
    [Theory]
    [InlineData(1, HttpStatusCode.ServiceUnavailable, HttpStatusCode.Conflict, 0)]
    [InlineData(2, HttpStatusCode.ServiceUnavailable, HttpStatusCode.Created, 1)]
    [InlineData(3, HttpStatusCode.Created, HttpStatusCode.Created, 1)]
    public async Task A_commit_whose_answer_is_lost_never_saves_twice(int commit, HttpStatusCode first, HttpStatusCode again, int saved)
    {
        _proxy.CutAtCommit(commit);
        await (await Save()).AssertStatusAsync(first);
        await (await Save()).AssertStatusAsync(again);

        Assert.Equal(saved, (await _api.TitlesAsync(Alice)).Count(t => t == "SECRET-CUT"));

        Task<HttpResponseMessage> Save() => _api.SendAsync("POST", "/api/recipes", Alice, RecipeJson("SECRET-CUT"), key: "cut-at-commit-key");
    }

    /// <summary>
    /// The web app gives up after 30 seconds (API_ATTEMPT_TIMEOUT_MS in src/api/retryPolicy.ts), and every answer
    /// has to be there before that.
    /// </summary>
    [Fact]
    public async Task A_network_that_says_nothing_is_a_503_before_the_web_app_gives_up()
    {
        _proxy.FallSilent();
        var seconds = new ConcurrentDictionary<string, double>();

        await AssertRefusedAsync([.. Reads.Concat(Writes).Select(r => (r.Name, Timed(r)))], HttpStatusCode.ServiceUnavailable, "cause");

        output.WriteLine(string.Join('\n', seconds.OrderByDescending(s => s.Value).Select(s => $"{s.Value:0.0} s {s.Key}")));
        Assert.DoesNotContain(seconds, s => s.Value >= 30);

        Func<Task<HttpResponseMessage>> Timed((string Name, Func<Task<HttpResponseMessage>> Send) request) => async () =>
        {
            var clock = Stopwatch.StartNew();
            var answer = await request.Send();
            seconds[request.Name] = clock.Elapsed.TotalSeconds;
            return answer;
        };
    }

    /// <summary>
    /// All ten connections wait for a lock, so the next request waits for one of them, and then is told. Twice ten
    /// writes, because a command gives up after eight seconds: the ten that stand in line before the read then
    /// take the connections of the first ten.
    /// </summary>
    [Fact]
    public async Task A_request_that_finds_every_connection_taken_waits_ten_seconds_and_is_a_503()
    {
        // Not through the proxy: this test needs only the lock, and the proxy shares this process's threads.
        using var api = Start(_database.App);
        await api.UntilStoreCheckAsync("ok");
        List<Task<HttpResponseMessage>> writes;

        // Reads too: a save counts the recipes first, and whoever is next in line would get its connection after that.
        await using (await _database.HoldReadsAndWritesAsync())
        {
            writes = [.. Enumerable.Range(0, 10).Select(Write)];
            await _database.UntilBlockedAsync(10);

            // The others wait ten seconds for a connection, and the first ten give theirs back after eight. Sent at
            // the same time, they would have two seconds to spare, which a slow machine may use up.
            await Task.Delay(TimeSpan.FromSeconds(3));
            writes.AddRange(Enumerable.Range(10, 10).Select(Write));

            // For the other ten to stand in line.
            await Task.Delay(500);
            var clock = Stopwatch.StartNew();

            using var read = await api.SendAsync("GET", "/api/meal-plan", Bob);

            await read.AssertStatusAsync(HttpStatusCode.ServiceUnavailable);
            Assert.InRange(clock.Elapsed.TotalSeconds, 9, 12);
        }

        // The first ten gave up, and the others were served as soon as the lock was gone.
        var statuses = (await Task.WhenAll(writes)).Select(write => write.StatusCode).Order();
        Assert.Equal([.. Enumerable.Repeat(HttpStatusCode.Created, 10), .. Enumerable.Repeat(HttpStatusCode.ServiceUnavailable, 10)], statuses);
        api.AssertLogsTellNothing();

        Task<HttpResponseMessage> Write(int i) =>
            Task.Run(() => api.SendAsync("POST", "/api/recipes", Alice, RecipeJson($"SECRET-{i}")));
    }
}
