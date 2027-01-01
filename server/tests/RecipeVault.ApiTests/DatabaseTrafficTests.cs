using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The day's limit for what is read from PostgreSQL. Next to nothing is sent in these tests, so the byte
/// budgets for what the API sends are far from used up and a refusal comes from here.
/// </summary>
public sealed class DatabaseTrafficTests
{
    private const long Megabyte = DatabaseUsageOptions.BytesPerMegabyte;
    private const string Photo = "/api/recipes/r-1/photo";
    private readonly MovableClock _clock = new(DailyByteApi.LateEvening);

    private TestApi Api(DatabaseProvider provider = DatabaseProvider.Postgres)
    {
        var api = UsageApi.Create(
            services =>
            {
                services.RemoveAll<TimeProvider>();
                services.AddSingleton<TimeProvider>(_clock);
                services.Configure<SharingOptions>(o => o.ReportEmail = SharingApi.ReportEmail);

                // The links are in the store in memory; the app's own filter would ask the database.
                services.RemoveAll<ShareLinkFilter>();
                services.AddSingleton<ShareLinkFilter>();
            },
            provider);
        DailyByteApi.AddRecipe(api, "r-1", 1);
        return api;
    }

    private static DatabaseTraffic Traffic(TestApi api) => api.Services.GetRequiredService<DatabaseTraffic>();

    private static async Task AssertRefusedAsync(HttpResponseMessage response, HttpStatusCode status, string message)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal("3601", Assert.Single(response.Headers.GetValues("Retry-After")));
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(message, body.GetProperty("error").GetString());
    }

    [Fact]
    public async Task Photos_go_first_then_lists_then_shared_links()
    {
        using var api = Api();
        var token = await SharingApi.TurnOn(api);
        Traffic(api).Add((80 * Megabyte) - 1);
        Assert.Equal(HttpStatusCode.NotFound, (await api.Client.GetAsync(Photo)).StatusCode);

        Traffic(api).Add(1);
        await AssertRefusedAsync(await api.Client.GetAsync(Photo), HttpStatusCode.ServiceUnavailable, DailyByteBudgetSetup.PhotosByAppMessage);
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes");

        Traffic(api).Add(20 * Megabyte);
        await AssertRefusedAsync(
            await api.Client.GetAsync("/api/recipes"), HttpStatusCode.ServiceUnavailable, DailyByteBudgetSetup.ListsByAppMessage);
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token)).StatusCode);

        Traffic(api).Add(20 * Megabyte);
        await AssertRefusedAsync(await SharingApi.Open(api, token), HttpStatusCode.TooManyRequests, DailyByteBudgetSetup.SharedMessage);
    }

    [Fact]
    public async Task Shared_links_end_with_their_own_part_and_take_nothing_from_photos_and_lists()
    {
        using var api = Api();
        var token = await SharingApi.TurnOn(api);
        Traffic(api).Add((40 * Megabyte) - 1, forSharedLink: true);
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token)).StatusCode);

        Traffic(api).Add(1, forSharedLink: true);
        await AssertRefusedAsync(await SharingApi.Open(api, token), HttpStatusCode.TooManyRequests, DailyByteBudgetSetup.SharedMessage);

        Traffic(api).Add((80 * Megabyte) - 1);
        Assert.Equal(HttpStatusCode.NotFound, (await api.Client.GetAsync(Photo)).StatusCode);
        Traffic(api).Add(1);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await api.Client.GetAsync(Photo)).StatusCode);
        Traffic(api).Add((20 * Megabyte) - 1);
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        Traffic(api).Add(1);
        await AssertRefusedAsync(
            await api.Client.GetAsync("/api/recipes"), HttpStatusCode.ServiceUnavailable, DailyByteBudgetSetup.ListsByAppMessage);
        Assert.Equal(
            [
                "100 MB were read from the database today: recipe lists are refused until midnight UTC",
                "120 MB were read from the database today: shared links are refused until midnight UTC",
                "40 MB were read for shared links today: shared links are refused until midnight UTC",
                "80 MB were read from the database today: photos are refused until midnight UTC",
            ],
            api.Logs.GetSnapshot()
                .Where(r => r.Level == LogLevel.Warning && r.Category!.EndsWith(nameof(DatabaseTraffic), StringComparison.Ordinal))
                .Select(r => r.Message).Order(StringComparer.Ordinal));

        _clock.Advance(TimeSpan.FromHours(2));
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token)).StatusCode);
    }

    [Fact]
    public async Task Saves_deletes_one_recipe_and_delete_my_data_work_whatever_was_read()
    {
        using var api = Api();
        Traffic(api).Add(long.MaxValue / 2);

        Assert.Equal(HttpStatusCode.Created, (await DailyByteApi.Save(api)).StatusCode);
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");
        await DailyByteApi.AssertNeverRefusedStillWork(api);
        using var erase = new HttpRequestMessage(HttpMethod.Delete, "/api/me/data");
        erase.Headers.Add("X-Confirm-Delete-All", "delete-all-my-recipes");
        Assert.True((await api.Client.SendAsync(erase)).IsSuccessStatusCode);
        Assert.Empty(api.Repository.All);
    }

    [Fact]
    public async Task Health_says_limited_and_midnight_ends_it()
    {
        using var api = Api();
        Traffic(api).Add(100 * Megabyte);
        Assert.Contains("\"status\":\"limited\"", await api.Client.GetStringAsync("/api/health"), StringComparison.Ordinal);

        _clock.Advance(TimeSpan.FromHours(1) + TimeSpan.FromSeconds(1));

        Assert.Contains("\"status\":\"ok\"", await api.Client.GetStringAsync("/api/health"), StringComparison.Ordinal);
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
    }

    [Fact]
    public async Task Another_database_has_no_such_limit()
    {
        using var api = Api(DatabaseProvider.Cosmos);
        Traffic(api).Add(1000 * Megabyte);

        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
    }

    [Fact]
    public async Task Each_limit_is_logged_once_a_day_also_when_many_reads_pass_it_together()
    {
        using var api = Api();
        await Task.WhenAll(Enumerable.Range(0, 1300).Select(_ => Task.Run(() => Traffic(api).Add(Megabyte / 10))));

        var warnings = api.Logs.GetSnapshot()
            .Where(r => r.Level == LogLevel.Warning && r.Category!.EndsWith(nameof(DatabaseTraffic), StringComparison.Ordinal));
        Assert.Equal(
            [
                "100 MB were read from the database today: recipe lists are refused until midnight UTC",
                "120 MB were read from the database today: shared links are refused until midnight UTC",
                "80 MB were read from the database today: photos are refused until midnight UTC",
            ],
            warnings.Select(w => w.Message).Order(StringComparer.Ordinal));
    }

    [Theory]
    [InlineData("CallerReadMegabytes", "0")]
    [InlineData("CallerReadMegabytes", "80")]
    [InlineData("CallerReadMegabytes", "34")]
    [InlineData("CallerSaveMegabytes", "0")]
    [InlineData("CallerSaveMegabytes", "51")]
    [InlineData("CallerSaveMegabytes", "59")]
    [InlineData("RefusePhotosMegabytes", "76")]
    [InlineData("SharedMegabytes", "0")]
    [InlineData("SharedMegabytes", "31")]
    [InlineData("SharedMegabytes", "62")]
    [InlineData("SharedMegabytes", "121")]
    [InlineData("DailyReadMegabytes", "0")]
    [InlineData("DailyReadMegabytes", "162")]
    [InlineData("DailyReadMegabytes", "99")]
    [InlineData("RefusePhotosMegabytes", "101")]
    [InlineData("RefusePhotosMegabytes", "-1")]
    [InlineData("RefuseListsMegabytes", "121")]
    [InlineData("MonthlyReadMegabytes", "3719")]
    [InlineData("MonthlyReadMegabytes", "2147483647")]
    [InlineData("StorageMegabytes", "0")]
    [InlineData("StorageWarnPercent", "0")]
    [InlineData("StorageWarnPercent", "101")]
    [InlineData("PublicRecipesHours", "0")]
    [InlineData("PublicRecipesHours", "25")]
    [InlineData("UnknownLinksHours", "0")]
    [InlineData("UnknownLinksHours", "169")]
    public async Task A_bad_setting_stops_the_start(string name, string value)
    {
        await using var provider = With(DatabaseProvider.Postgres, name, value);

        var error = await Assert.ThrowsAsync<OptionsValidationException>(
            () => provider.GetRequiredService<IAsyncStartupValidator>().ValidateAsync(CancellationToken.None));

        Assert.Equal(typeof(DatabaseUsageOptions), error.OptionsType);
        Assert.Contains("DatabaseUsage", error.Message, StringComparison.Ordinal);
    }

    /// <summary>Or a limit that only PostgreSQL has would keep the app from going back to the other database.</summary>
    [Theory]
    [InlineData(DatabaseProvider.Cosmos, "CallerReadMegabytes", "34")]
    [InlineData(DatabaseProvider.Cosmos, "CallerReadMegabytes", "many")]
    [InlineData(DatabaseProvider.LocalFile, "DailyReadMegabytes", "0")]
    public async Task With_another_database_a_bad_setting_does_nothing(DatabaseProvider database, string name, string value)
    {
        await using var provider = With(database, name, value);

        // At the start, and when something reads the settings later.
        await provider.GetRequiredService<IAsyncStartupValidator>().ValidateAsync(CancellationToken.None);
        Assert.Equal(
            JsonSerializer.Serialize(new DatabaseUsageOptions()),
            JsonSerializer.Serialize(provider.GetRequiredService<IOptions<DatabaseUsageOptions>>().Value));
    }

    /// <summary>The whole app, which chooses the database itself from the settings.</summary>
    [Fact]
    public async Task The_way_back_to_Cosmos_is_open_with_a_bad_setting()
    {
        using var api = TestApi.LocalDev(
            ("Database:Provider", "Cosmos"), ("Cosmos:Endpoint", "https://localhost:1/"), ("DatabaseUsage:CallerReadMegabytes", "34"));

        Assert.Equal(DatabaseProvider.Cosmos, api.Services.GetRequiredService<DatabaseChoice>().Provider);
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/health");
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
    }

    /// <summary>The app's own set-up without the host, as RateLimitingTests does and says why.</summary>
    private static ServiceProvider With(DatabaseProvider database, string name, string value)
    {
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(new ConfigurationBuilder()
            .AddInMemoryCollection([new($"DatabaseUsage:{name}", value)])
            .Build());
        services.AddSingleton(new DatabaseChoice(database, IsAssumed: false));
        services.AddRecipeVaultDatabaseUsage();
        return services.BuildServiceProvider();
    }

    [Fact]
    public void The_shipped_settings_are_the_defaults_of_the_class()
    {
        // With PostgreSQL, because they are not read otherwise.
        using var api = UsageApi.Create();

        Assert.Equal(
            JsonSerializer.Serialize(new DatabaseUsageOptions()),
            JsonSerializer.Serialize(api.Services.GetRequiredService<IOptions<DatabaseUsageOptions>>().Value));
    }
}
