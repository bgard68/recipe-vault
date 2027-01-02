using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;
using static RecipeVault.ApiTests.DailyByteApi;

namespace RecipeVault.ApiTests;

/// <summary>
/// The daily byte budgets over HTTP: what each one refuses or cuts, what goes on working, when they
/// start again and where they hold. The recipes are sent uncompressed, so sizes are what they look like.
/// </summary>
public sealed class DailyByteBudgetTests
{
    private const string ListsText =
        "You have reached today's limit for loading recipes. It resets at midnight UTC, within 24 hours. You can still save recipes.";

    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    private static Task<HttpResponseMessage> GetAs(TestApi api, string token, string url)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return api.Client.SendAsync(request);
    }

    private static async Task AssertCut(Func<Task<HttpResponseMessage>> send)
    {
        var failure = await Record.ExceptionAsync(send);
        Assert.True(failure is HttpRequestException or OperationCanceledException or IOException, $"Not cut: {failure}");
    }

    private static void ListLimits(DailyByteOptions limits, int refuse, int cut)
    {
        limits.UserListsRefuseMegabytes = refuse;
        limits.UserListsCutMegabytes = cut;
    }

    [Theory]
    [InlineData("/api/recipes")]
    [InlineData("/api/recipes?limit=1")]
    public async Task Lists_past_the_limit_are_429_and_everything_else_works(string url)
    {
        using var api = Create(o => ListLimits(o, refuse: 1, cut: 2));
        AddRecipe(api, "r-1", 600);
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes");

        await AssertRefused(await api.Client.GetAsync(url), ListsText);

        Assert.Equal(HttpStatusCode.Created, (await Save(api)).StatusCode);
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");
        await AssertNeverRefusedStillWork(api);
    }

    [Fact]
    public async Task A_list_that_runs_past_the_cut_is_broken_off_and_then_lists_are_429()
    {
        using var api = Create(o => ListLimits(o, refuse: 1, cut: 2));
        for (var i = 0; i < 10; i++)
        {
            AddRecipe(api, "r-" + i, 500);
        }

        await AssertCut(() => api.Client.GetAsync("/api/recipes"));

        Assert.InRange(Used(api), 1_000_000, 2_000_000);
        await AssertRefused(await api.Client.GetAsync("/api/recipes"), ListsText);
        Assert.Equal(HttpStatusCode.Created, (await Save(api)).StatusCode);
        await AssertNeverRefusedStillWork(api);
        Assert.Empty(api.ErrorLogs());
    }

    [Fact]
    public async Task A_compressed_list_is_cut_by_what_is_sent_too()
    {
        using var api = Create(o => ListLimits(o, refuse: 1, cut: 2));
        var random = new Random(1);
        for (var i = 0; i < 10; i++)
        {
            // Random text shrinks by about a quarter only: some 3 MB of the 4 are left.
            var bytes = new byte[300_000];
            random.NextBytes(bytes);
            api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-" + i) with { Notes = Convert.ToBase64String(bytes) });
        }

        var request = new HttpRequestMessage(HttpMethod.Get, "/api/recipes");
        request.Headers.AcceptEncoding.Add(new StringWithQualityHeaderValue("br"));
        await AssertCut(() => api.Client.SendAsync(request));

        Assert.InRange(Used(api), 1_000_000, 2_000_000);
        await AssertRefused(await api.Client.GetAsync("/api/recipes"), ListsText);
        Assert.Empty(api.ErrorLogs());
    }

    [Fact]
    public async Task Lists_let_in_together_are_held_to_one_cut()
    {
        using var api = Create(o => ListLimits(o, refuse: 1, cut: 2));
        AddRecipe(api, "r-1", 900);
        using var running = new SemaphoreSlim(0);
        var finish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        api.Repository.BeforeList = _ =>
        {
            running.Release();
            return finish.Task;
        };
        var lists = Enumerable.Range(0, 4).Select(_ => Record.ExceptionAsync(() => api.Client.GetAsync("/api/recipes"))).ToList();
        for (var i = 0; i < 4; i++)
        {
            Assert.True(await running.WaitAsync(Patience));
        }

        finish.SetResult();
        var failures = await Task.WhenAll(lists);

        // Two would have fitted; written side by side, they may also all run into the cut.
        Assert.InRange(failures.Count(f => f is null), 0, 2);
        Assert.InRange(Used(api), 1_000_000, 2_010_000);
    }

    [Fact]
    public async Task A_running_list_counts_before_it_is_finished()
    {
        using var api = Create(o => ListLimits(o, refuse: 1, cut: 9));
        AddRecipe(api, "r-1", 2_000);

        // Only the headers are read: the rest is still on its way.
        using var unread = await api.Client.SendAsync(new HttpRequestMessage(HttpMethod.Get, "/api/recipes"), HttpCompletionOption.ResponseHeadersRead);

        // The headers come with the first few hundred bytes; the megabytes are counted just after.
        Assert.True(SpinWait.SpinUntil(() => Used(api) >= 1_000_000, Patience));

        await AssertRefused(await api.Client.GetAsync("/api/recipes"), ListsText);
    }

    [Fact]
    public async Task Other_answers_past_the_limit_are_429_saves_included()
    {
        using var api = Create(o => o.UserOtherRefuseMegabytes = 1);
        AddRecipe(api, "r-1", 600);
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");

        const string Text = "You have reached today's limit for using the app. It resets at midnight UTC, within 24 hours. You can still delete recipes and stop sharing.";
        await AssertRefused(await api.Client.GetAsync("/api/recipes/r-1"), Text);
        await AssertRefused(await api.Client.GetAsync("/api/recipes/missing"), Text);
        await AssertRefused(await Save(api), Text);

        Assert.DoesNotContain(api.Repository.All, r => r.Title == "Soup");
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        await AssertNeverRefusedStillWork(api);
    }

    [Fact]
    public async Task A_list_refusal_does_not_promise_saving_when_that_is_refused_too()
    {
        using var api = Create(o =>
        {
            ListLimits(o, refuse: 1, cut: 9);
            o.UserOtherRefuseMegabytes = 1;
        });
        AddRecipe(api, "r-1", 1_100);
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");

        await AssertRefused(await api.Client.GetAsync("/api/recipes"), DailyByteBudgetSetup.OtherMessage);
    }

    [Fact]
    public async Task Another_read_past_the_cut_is_broken_off_and_then_429()
    {
        using var api = Create(o => (o.UserOtherRefuseMegabytes, o.UserOtherReadsCutMegabytes) = (1, 1));
        AddRecipe(api, "r-1", 700);
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");

        await AssertCut(() => api.Client.GetAsync("/api/recipes/r-1"));

        await AssertRefused(await api.Client.GetAsync("/api/recipes/r-1"), DailyByteBudgetSetup.OtherMessage);
    }

    [Fact]
    public async Task The_answer_to_a_save_arrives_whole_where_a_read_would_be_cut()
    {
        using var api = Create(o => (o.UserOtherRefuseMegabytes, o.UserOtherReadsCutMegabytes) = (1, 1));
        var recipes = Enumerable.Range(0, 100).Select(i => new { title = "Soup " + i, notes = new string('n', 10_000) }).ToArray();
        AddRecipe(api, "r-1", 700);
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");

        var imported = await api.Client.PostAsJsonAsync("/api/recipes/import", recipes);

        Assert.Equal(HttpStatusCode.Created, imported.StatusCode);
        Assert.Equal(100, (await imported.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("recipes").GetArrayLength());
        Assert.True(Used(api) > 1_700_000);
    }

    [Fact]
    public async Task One_user_out_of_budget_leaves_the_others_theirs()
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntraAt(
            new MovableClock(LateEvening),
            tenant,
            settings: [("DailyBytes:Enabled", "true"), ("DailyBytes:UserListsRefuseMegabytes", "1")]);
        AddRecipe(api, "r-1", 1_100, "user-1");
        var first = tenant.Token(new Dictionary<string, object> { ["oid"] = "user-1", ["name"] = "Test User" });
        var second = tenant.Token(new Dictionary<string, object> { ["oid"] = "user-2", ["name"] = "Test User" });
        Assert.Equal(HttpStatusCode.OK, (await GetAs(api, first, "/api/recipes")).StatusCode);

        Assert.Equal(HttpStatusCode.TooManyRequests, (await GetAs(api, first, "/api/recipes")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await GetAs(api, second, "/api/recipes")).StatusCode);
    }

    [Fact]
    public async Task Shared_links_past_an_address_s_limit_are_429_for_that_address_only()
    {
        using var api = Create(o => (o.SharedRefuseMegabytes, o.SharedCutMegabytes) = (1, 2));
        AddRecipe(api, "r-1", 600);
        var token = await SharingApi.TurnOn(api);
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token, "2001:db8:1:2::1")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token, "2001:db8:1:2::2")).StatusCode);

        // The same /64, and what it wrote itself to the left of its address, are the same caller.
        await AssertRefused(await SharingApi.Open(api, token, "198.51.100.7, 2001:db8:1:2::3"), DailyByteBudgetSetup.SharedMessage);

        // A link that does not work gets the same answer, so the refusal says nothing about the link.
        await AssertRefused(await SharingApi.Open(api, SharingApi.Unknown, "2001:db8:1:2::1"), DailyByteBudgetSetup.SharedMessage);
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token, "2001:db8:1:3::1")).StatusCode);
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        await AssertNeverRefusedStillWork(api);
    }

    [Fact]
    public async Task A_shared_recipe_past_the_address_s_cut_is_broken_off_and_then_429()
    {
        using var api = Create(o => (o.SharedRefuseMegabytes, o.SharedCutMegabytes) = (1, 1));
        AddRecipe(api, "r-1", 1_100);
        var token = await SharingApi.TurnOn(api);

        await AssertCut(() => SharingApi.Open(api, token, "203.0.113.1"));

        await AssertRefused(await SharingApi.Open(api, token, "203.0.113.1"), DailyByteBudgetSetup.SharedMessage);
        await AssertStatus(HttpStatusCode.OK, api, "/api/health");
    }

    [Fact]
    public async Task Shared_links_past_the_total_are_429_for_every_address()
    {
        using var api = Create(o => (o.SharedInTotalRefuseMegabytes, o.SharedInTotalCutMegabytes) = (1, 2));
        AddRecipe(api, "r-1", 600);
        var token = await SharingApi.TurnOn(api);
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token, "203.0.113.1")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token, "203.0.113.2")).StatusCode);

        await AssertRefused(await SharingApi.Open(api, token, "203.0.113.3"), DailyByteBudgetSetup.SharedMessage);

        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        Assert.Equal(HttpStatusCode.Created, (await Save(api)).StatusCode);
    }

    [Fact]
    public async Task A_shared_recipe_past_the_total_s_cut_is_broken_off_and_then_429_for_everyone()
    {
        using var api = Create(o => (o.SharedInTotalRefuseMegabytes, o.SharedInTotalCutMegabytes) = (1, 1));
        AddRecipe(api, "r-1", 1_100);
        var token = await SharingApi.TurnOn(api);

        await AssertCut(() => SharingApi.Open(api, token, "203.0.113.1"));

        await AssertRefused(await SharingApi.Open(api, token, "203.0.113.2"), DailyByteBudgetSetup.SharedMessage);
    }

    [Fact]
    public async Task The_app_s_first_limit_stops_lists_and_shared_links_and_its_second_the_rest()
    {
        using var api = Create(o => (o.AppRefuseListsAndSharedMegabytes, o.AppRefuseOtherMegabytes) = (1, 2));
        AddRecipe(api, "r-1", 1_100);
        var token = await SharingApi.TurnOn(api);
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");

        await AssertRefused(
            await api.Client.GetAsync("/api/recipes"),
            "The app has reached today's limit for loading recipes. It resets at midnight UTC, within 24 hours. You can still save recipes.");
        await AssertRefused(await SharingApi.Open(api, token, "203.0.113.1"), DailyByteBudgetSetup.SharedMessage);
        Assert.Equal(HttpStatusCode.Created, (await Save(api)).StatusCode);

        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");

        const string Text = "The app has reached today's limit. It resets at midnight UTC, within 24 hours. You can still delete recipes and stop sharing.";
        await AssertRefused(await Save(api), Text);
        await AssertRefused(await api.Client.GetAsync("/api/recipes"), Text);
        await AssertNeverRefusedStillWork(api);
    }

    [Fact]
    public async Task Large_reads_of_several_accounts_together_are_cut_at_the_app_s_limit()
    {
        const int Accounts = 4;
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntraAt(
            new MovableClock(LateEvening),
            tenant,
            settings:
            [
                ("DailyBytes:Enabled", "true"),
                ("DailyBytes:AppRefuseListsAndSharedMegabytes", "1"),
                ("DailyBytes:AppRefuseOtherMegabytes", "2"),
                ("DailyBytes:AppCutMegabytes", "2"),
            ]);
        var tokens = Enumerable.Range(0, Accounts)
            .Select(i => tenant.Token(new Dictionary<string, object> { ["oid"] = "user-" + i, ["name"] = "Test User" }))
            .ToList();
        for (var i = 0; i < Accounts; i++)
        {
            AddRecipe(api, "r-1", 1_500, "user-" + i);
        }

        using var running = new SemaphoreSlim(0);
        var finish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        api.Repository.BeforeList = _ =>
        {
            running.Release();
            return finish.Task;
        };
        var lists = tokens.Select(t => Record.ExceptionAsync(() => GetAs(api, t, "/api/recipes"))).ToList();
        for (var i = 0; i < Accounts; i++)
        {
            Assert.True(await running.WaitAsync(Patience));
        }

        // All four were let in, each far below its own 25 MB; 6 MB are waiting to be sent.
        finish.SetResult();
        var failures = await Task.WhenAll(lists);

        Assert.InRange(failures.Count(f => f is null), 0, 1);
        Assert.InRange(Used(api), 1_000_000, 2_000_000);
    }

    [Fact]
    public async Task Past_the_app_s_cut_a_running_save_arrives_whole_and_health_and_deletes_work()
    {
        using var api = Create();
        AddRecipe(api, "r-1", 700);
        var budget = api.Services.GetRequiredService<DailyByteBudget>();

        // The save is let in, and the app's 155 MB are gone before it is answered.
        api.Repository.BeforeReplace = _ => budget.TryCount(null, 155_000_000);
        using var saved = await api.Client.PutAsJsonAsync("/api/recipes/r-1", new { favorite = true });

        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        Assert.True((await saved.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("favorite").GetBoolean());
        Assert.True(Used(api) > 155_000_000);
        await AssertRefused(await api.Client.GetAsync("/api/recipes"), DailyByteBudgetSetup.OtherByAppMessage);
        await AssertNeverRefusedStillWork(api);
    }

    /// <summary>The web app's start-up asks both, and would keep trying for 90 seconds if either were refused.</summary>
    [Theory]
    [InlineData("GET", "/api/health", true)]
    [InlineData("GET", "/api/health", false)]
    [InlineData("HEAD", "/api/health", true)]
    [InlineData("HEAD", "/api/health", false)]
    [InlineData("GET", "/api/auth/status", true)]
    [InlineData("GET", "/api/auth/status", false)]
    public async Task Health_and_auth_status_answer_with_every_budget_used_up(string method, string url, bool signedIn)
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntraAt(new MovableClock(LateEvening), tenant, ("DailyBytes:Enabled", "true"));
        var token = tenant.Token(new Dictionary<string, object> { ["oid"] = "user-1", ["name"] = "Test User" });
        var budget = api.Services.GetRequiredService<DailyByteBudget>();
        foreach (var kind in Enum.GetValues<DailyByteKind>())
        {
            // The test client has no address, which is the key "unknown".
            var key = kind == DailyByteKind.Shared ? ClientAddressKey.Unknown : "user-1";
            Assert.True(budget.TryCount(new DailyByteCaller(kind, key, MayBeCut: false), 60_000_000));
        }

        // Each kind is refused, and for the user so is everything else, the app's 150 MB being gone.
        Assert.Equal(HttpStatusCode.TooManyRequests, (await GetAs(api, token, "/api/recipes")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await GetAs(api, token, "/api/auth/me")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await SharingApi.Open(api, SharingApi.Unknown)).StatusCode);

        var request = new HttpRequestMessage(new HttpMethod(method), url);
        request.Headers.Authorization = signedIn ? new AuthenticationHeaderValue("Bearer", token) : null;
        using var response = await api.Client.SendAsync(request);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.False(response.Headers.Contains("Retry-After"));
    }

    /// <summary>The body of a health answer, checked to be a 200.</summary>
    private static async Task<string> Health(TestApi api)
    {
        using var response = await api.Client.GetAsync("/api/health");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadAsStringAsync();
    }

    [Fact]
    public async Task Health_is_limited_from_the_app_s_first_limit_until_midnight_utc_unless_the_store_is_unavailable()
    {
        var clock = new MovableClock(LateEvening);
        using var api = Create(clock: clock);
        var budget = api.Services.GetRequiredService<DailyByteBudget>();
        budget.TryCount(null, 109_000_000);
        var healthy = await Health(api);
        Assert.Contains("\"status\":\"ok\"", healthy, StringComparison.Ordinal);

        budget.TryCount(null, 1_000_000);

        await AssertRefused(await api.Client.GetAsync("/api/recipes"), DailyByteBudgetSetup.ListsByAppMessage);
        Assert.Equal(healthy.Replace("\"status\":\"ok\"", "\"status\":\"limited\"", StringComparison.Ordinal), await Health(api));

        // Only once the check at start-up has set its own result, which would replace this one.
        var storeCheck = api.Services.GetRequiredService<StoreCheckResult>();
        Assert.True(SpinWait.SpinUntil(() => storeCheck.Value == StoreCheckResult.Ok, Patience));
        storeCheck.Set(StoreCheckResult.Failed);
        Assert.Contains("\"status\":\"unavailable\"", await Health(api), StringComparison.Ordinal);
        storeCheck.Set(StoreCheckResult.Ok);

        clock.Advance(TimeSpan.FromMilliseconds(3_600_500));
        Assert.Equal(healthy, await Health(api));
    }

    [Fact]
    public async Task Health_stays_ok_when_a_user_or_an_address_is_out_of_its_own_budget()
    {
        using var api = Create(o =>
        {
            ListLimits(o, refuse: 1, cut: 2);
            (o.UserOtherRefuseMegabytes, o.SharedRefuseMegabytes) = (1, 1);
        });
        var budget = api.Services.GetRequiredService<DailyByteBudget>();
        budget.TryCount(new DailyByteCaller(DailyByteKind.Lists, Me, MayBeCut: false), 1_000_000);
        budget.TryCount(new DailyByteCaller(DailyByteKind.Other, Me, MayBeCut: false), 1_000_000);
        budget.TryCount(new DailyByteCaller(DailyByteKind.Shared, ClientAddressKey.Unknown, MayBeCut: false), 1_000_000);
        await AssertStatus(HttpStatusCode.TooManyRequests, api, "/api/recipes");
        await AssertStatus(HttpStatusCode.TooManyRequests, api, "/api/recipes/r-1");
        Assert.Equal(HttpStatusCode.TooManyRequests, (await SharingApi.Open(api, SharingApi.Unknown)).StatusCode);

        Assert.Contains("\"status\":\"ok\"", await Health(api), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("recipe-vault-api", null, "limited")]
    [InlineData("recipe-vault-api", "false", "ok")]
    [InlineData("", null, "ok")]
    public async Task Health_is_limited_only_where_the_budgets_hold(string siteName, string? enabled, string expected)
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntraAt(
            new MovableClock(LateEvening), tenant, ("WEBSITE_SITE_NAME", siteName), ("DailyBytes:Enabled", enabled));

        // Also what is left of a count when the budgets are turned off while the API runs.
        api.Services.GetRequiredService<DailyByteBudget>().TryCount(null, 110_000_000);

        Assert.Contains($"\"status\":\"{expected}\"", await Health(api), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Without_a_sign_in_it_is_still_the_401_when_the_app_is_out_of_budget()
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntraAt(
            new MovableClock(LateEvening),
            tenant,
            settings:
            [
                ("DailyBytes:Enabled", "true"),
                ("DailyBytes:AppRefuseListsAndSharedMegabytes", "1"),
                ("DailyBytes:AppRefuseOtherMegabytes", "1"),
            ]);
        api.Services.GetRequiredService<DailyByteBudget>().TryCount(null, 1_000_000);

        await AssertStatus(HttpStatusCode.Unauthorized, api, "/api/recipes");
        await AssertStatus(HttpStatusCode.Unauthorized, api, "/api/recipes/r-1");
    }

    [Fact]
    public async Task At_midnight_utc_every_budget_starts_again()
    {
        var clock = new MovableClock(LateEvening);
        using var api = Create(
            o =>
            {
                ListLimits(o, refuse: 1, cut: 2);
                (o.UserOtherRefuseMegabytes, o.SharedRefuseMegabytes, o.SharedInTotalRefuseMegabytes) = (1, 1, 1);
                (o.AppRefuseListsAndSharedMegabytes, o.AppRefuseOtherMegabytes) = (3, 3);
            },
            clock);
        AddRecipe(api, "r-1", 1_100);
        var token = await SharingApi.TurnOn(api);
        async Task<HttpStatusCode[]> All() =>
        [
            (await api.Client.GetAsync("/api/recipes")).StatusCode,
            (await api.Client.GetAsync("/api/recipes/r-1")).StatusCode,
            (await SharingApi.Open(api, token, "203.0.113.1")).StatusCode,
        ];
        Assert.All(await All(), s => Assert.Equal(HttpStatusCode.OK, s));
        Assert.All(await All(), s => Assert.Equal(HttpStatusCode.TooManyRequests, s));

        clock.Advance(TimeSpan.FromHours(1));
        await AssertRefused(await api.Client.GetAsync("/api/recipes"), DailyByteBudgetSetup.OtherMessage, retryAfter: "1");

        clock.Advance(TimeSpan.FromMilliseconds(500));
        Assert.All(await All(), s => Assert.Equal(HttpStatusCode.OK, s));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("br")]
    [InlineData("gzip")]
    public async Task What_counts_is_the_body_as_sent_plus_400(string? encoding)
    {
        using var api = Create();
        AddRecipe(api, "r-1", 300);
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/recipes");
        if (encoding is not null)
        {
            request.Headers.AcceptEncoding.Add(new StringWithQualityHeaderValue(encoding));
        }

        var before = Used(api);
        var body = await (await api.Client.SendAsync(request)).Content.ReadAsByteArrayAsync();

        Assert.Equal(before + body.Length + 400, Used(api));
        Assert.Equal(encoding is null, body.Length > 300_000);
    }

    [Fact]
    public async Task Every_answer_counts_for_the_app_health_errors_and_refusals_included()
    {
        using var api = Create(o => ListLimits(o, refuse: 1, cut: 1));
        AddRecipe(api, "r-1", 1_100);
        await AssertCut(() => api.Client.GetAsync("/api/recipes"));

        foreach (var url in new[] { "/api/health", "/api/recipes/missing", "/api/nothing-here", "/api/recipes" })
        {
            var before = Used(api);
            var body = await (await api.Client.GetAsync(url)).Content.ReadAsByteArrayAsync();
            Assert.Equal(before + body.Length + 400, Used(api));
        }
    }

    [Fact]
    public async Task Locally_the_budgets_are_off()
    {
        using var api = TestApi.LocalDev(("DailyBytes:UserListsRefuseMegabytes", "1"), ("DailyBytes:UserListsCutMegabytes", "1"));
        AddRecipe(api, "r-1", 1_100);

        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        Assert.Equal(0, Used(api));
    }

    [Theory]
    [InlineData(null, HttpStatusCode.TooManyRequests)]
    [InlineData("false", HttpStatusCode.OK)]
    public async Task On_app_service_they_are_on_unless_turned_off(string? enabled, HttpStatusCode expected)
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntraAt(
            new MovableClock(LateEvening),
            tenant,
            settings:
            [
                ("WEBSITE_SITE_NAME", "recipe-vault-api"),
                ("DailyBytes:UserListsRefuseMegabytes", "1"),
                ("DailyBytes:Enabled", enabled),
            ]);
        AddRecipe(api, "r-1", 1_100, "user-1");
        var token = tenant.Token(new Dictionary<string, object> { ["oid"] = "user-1", ["name"] = "Test User" });
        Assert.Equal(HttpStatusCode.OK, (await GetAs(api, token, "/api/recipes")).StatusCode);

        Assert.Equal(expected, (await GetAs(api, token, "/api/recipes")).StatusCode);
    }

    [Fact]
    public async Task A_budget_that_runs_out_is_logged_once_without_saying_whose()
    {
        using var api = Create(o =>
        {
            ListLimits(o, refuse: 1, cut: 9);
            (o.SharedRefuseMegabytes, o.SharedCutMegabytes) = (1, 1);
        });
        AddRecipe(api, "r-1", 1_100);
        var token = await SharingApi.TurnOn(api);
        for (var i = 0; i < 3; i++)
        {
            (await api.Client.GetAsync("/api/recipes")).Dispose();
            await Record.ExceptionAsync(() => SharingApi.Open(api, token, "203.0.113.1"));
        }

        var lines = api.Logs.GetSnapshot().Where(r => r.Category == typeof(DailyByteBudget).FullName).ToList();

        Assert.Equal(
            [
                "Daily byte budget used up until midnight UTC: recipe lists of one user",
                "Daily byte budget used up until midnight UTC: shared links to one address",
            ],
            lines.Select(l => l.Message));
        Assert.All(lines, l => Assert.Equal(LogLevel.Warning, l.Level));
        Assert.DoesNotContain(api.Logs.GetSnapshot(), r => r.Message.Contains("203.0.113.1", StringComparison.Ordinal));
    }

    [Fact]
    public void The_shipped_budgets_are_the_agreed_ones()
    {
        using var api = TestApi.LocalDev();
        var o = api.Services.GetRequiredService<IOptions<DailyByteOptions>>().Value;

        Assert.Null(o.Enabled);
        Assert.Equal((25, 30), (o.UserListsRefuseMegabytes, o.UserListsCutMegabytes));
        Assert.Equal((15, 20), (o.UserOtherRefuseMegabytes, o.UserOtherReadsCutMegabytes));
        Assert.Equal((3, 5), (o.SharedRefuseMegabytes, o.SharedCutMegabytes));
        Assert.Equal((30, 35), (o.SharedInTotalRefuseMegabytes, o.SharedInTotalCutMegabytes));
        Assert.Equal((110, 150, 155), (o.AppRefuseListsAndSharedMegabytes, o.AppRefuseOtherMegabytes, o.AppCutMegabytes));
    }

    [Theory]
    [InlineData("UserListsRefuseMegabytes", "0")]
    [InlineData("UserListsCutMegabytes", "0")]
    [InlineData("UserOtherRefuseMegabytes", "0")]
    [InlineData("UserOtherReadsCutMegabytes", "0")]
    [InlineData("SharedRefuseMegabytes", "-1")]
    [InlineData("SharedCutMegabytes", "0")]
    [InlineData("SharedInTotalRefuseMegabytes", "0")]
    [InlineData("SharedInTotalCutMegabytes", "0")]
    [InlineData("AppRefuseListsAndSharedMegabytes", "0")]
    [InlineData("AppRefuseOtherMegabytes", "-5")]
    [InlineData("UserListsCutMegabytes", "24")]
    [InlineData("UserOtherReadsCutMegabytes", "14")]
    [InlineData("SharedCutMegabytes", "2")]
    [InlineData("SharedInTotalCutMegabytes", "29")]
    [InlineData("AppCutMegabytes", "0")]
    [InlineData("AppCutMegabytes", "149")]
    [InlineData("AppRefuseListsAndSharedMegabytes", "156")]
    public async Task A_budget_that_makes_no_sense_fails_startup_validation(string setting, string value)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["DailyBytes:" + setting] = value })
            .Build();
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddRecipeVaultDailyByteBudget();
        await using var provider = services.BuildServiceProvider();

        await Assert.ThrowsAsync<OptionsValidationException>(
            () => provider.GetRequiredService<IAsyncStartupValidator>().ValidateAsync(CancellationToken.None));
    }
}
