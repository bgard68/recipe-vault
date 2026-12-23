using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;
using static RecipeVault.ApiTests.DailyByteApi;

namespace RecipeVault.ApiTests;

/// <summary>
/// Pictures have limits of their own, so that they use up nothing the rest of the app needs: how
/// many are saved in a minute, and how many bytes of them are sent in a day.
/// </summary>
public sealed class PhotoLimitTests
{
    private const string PhotosText =
        "You have reached today's limit for loading photos. It resets at midnight UTC, within 24 hours. You can still save recipes.";

    private const string PhotosByAppText =
        "The app has reached today's limit for loading photos. It resets at midnight UTC, within 24 hours. You can still save recipes.";

    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    /// <summary>Close to the largest picture: eleven of them are more than 1 MB.</summary>
    private static readonly byte[] Large = TestJpeg.Make(960, 960, scanBytes: 99_000);

    private static string Photo(string id = "r-1") => $"/api/recipes/{id}/photo";

    private static async Task<HttpResponseMessage> Put(TestApi api, byte[] jpeg, string? token = null, string address = "203.0.113.1")
    {
        var request = new HttpRequestMessage(HttpMethod.Put, Photo()) { Content = new ByteArrayContent(jpeg) };
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("image/jpeg");
        request.Headers.Authorization = token is null ? null : new AuthenticationHeaderValue("Bearer", token);
        request.Headers.TryAddWithoutValidation("X-Forwarded-For", address);
        return await api.Client.SendAsync(request);
    }

    private static async Task AssertTooMany(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.TooManyRequests, response.StatusCode);
        Assert.True(int.Parse(Assert.Single(response.Headers.GetValues("Retry-After")), System.Globalization.CultureInfo.InvariantCulture) > 0);
        Assert.Equal(
            RateLimitingSetup.TooManyRequestsMessage,
            JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.GetProperty("error").GetString());
    }

    [Fact]
    public async Task Saving_pictures_has_its_own_budget_per_address_and_everything_else_keeps_working()
    {
        using var api = TestApi.LocalDev(("RateLimiting:PhotosPerMinute", "2"));
        api.Repository.Add(InMemoryRecipeRepository.Sample(Me, "r-1"));
        Assert.Equal(HttpStatusCode.OK, (await Put(api, TestJpeg.Canvas)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Put(api, TestJpeg.Canvas)).StatusCode);

        await AssertTooMany(await Put(api, TestJpeg.Canvas));

        Assert.Equal(HttpStatusCode.OK, (await Put(api, TestJpeg.Canvas, address: "203.0.113.2")).StatusCode);
        await AssertStatus(HttpStatusCode.OK, api, Photo());
        Assert.Equal(HttpStatusCode.Created, (await Save(api)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await api.Client.DeleteAsync(Photo())).StatusCode);
    }

    [Fact]
    public async Task One_user_over_several_addresses_shares_one_budget_for_pictures()
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntra(tenant, settings: [("RateLimiting:UserPhotosPerMinute", "2")]);
        string TokenOf(string user) => tenant.Token(new Dictionary<string, object> { ["oid"] = user, ["name"] = "Test User" });
        api.Repository.Add(InMemoryRecipeRepository.Sample("user-1", "r-1"));
        api.Repository.Add(InMemoryRecipeRepository.Sample("user-2", "r-1"));
        Assert.Equal(HttpStatusCode.OK, (await Put(api, TestJpeg.Canvas, TokenOf("user-1"), "203.0.113.1")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Put(api, TestJpeg.Canvas, TokenOf("user-1"), "203.0.113.2")).StatusCode);

        await AssertTooMany(await Put(api, TestJpeg.Canvas, TokenOf("user-1"), "203.0.113.3"));

        Assert.Equal(HttpStatusCode.OK, (await Put(api, TestJpeg.Canvas, TokenOf("user-2"), "203.0.113.3")).StatusCode);
    }

    [Fact]
    public void The_shipped_limits_are_30_saves_a_minute_25_and_30_MB_a_day_and_80_MB_for_the_app()
    {
        using var api = TestApi.LocalDev();
        var rate = api.Services.GetRequiredService<IOptions<RateLimitOptions>>().Value;
        var bytes = api.Services.GetRequiredService<IOptions<DailyByteOptions>>().Value;

        Assert.Equal((30, 30), (rate.PhotosPerMinute, rate.UserPhotosPerMinute));
        Assert.Equal(
            (25, 30, 80),
            (bytes.UserPhotosRefuseMegabytes, bytes.UserPhotosCutMegabytes, bytes.AppRefusePhotosMegabytes));
    }

    [Theory]
    [InlineData("RateLimiting:PhotosPerMinute", "0")]
    [InlineData("RateLimiting:UserPhotosPerMinute", "0")]
    [InlineData("DailyBytes:UserPhotosRefuseMegabytes", "0")]
    [InlineData("DailyBytes:AppRefusePhotosMegabytes", "0")]
    [InlineData("DailyBytes:UserPhotosCutMegabytes", "24")]
    public async Task A_limit_that_makes_no_sense_fails_startup_validation(string key, string value)
    {
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(
            new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { [key] = value }).Build());
        services.AddRecipeVaultRateLimiting();
        services.AddRecipeVaultDailyByteBudget();
        await using var provider = services.BuildServiceProvider();

        await Assert.ThrowsAsync<OptionsValidationException>(
            () => provider.GetRequiredService<IAsyncStartupValidator>().ValidateAsync(CancellationToken.None));
    }

    /// <summary>Loads the large picture until just over 1 MB has been sent.</summary>
    private static async Task LoadOneMegabyteAsync(TestApi api)
    {
        AddRecipe(api, "r-1", 1);
        Assert.Equal(HttpStatusCode.OK, (await Put(api, Large)).StatusCode);
        for (var i = 0; i < 11; i++)
        {
            await AssertStatus(HttpStatusCode.OK, api, Photo());
        }
    }

    private static async Task AssertEverythingElseWorksAsync(TestApi api)
    {
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");
        Assert.Equal(HttpStatusCode.Created, (await Save(api)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Put(api, TestJpeg.Canvas)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await api.Client.DeleteAsync(Photo())).StatusCode);
        await AssertNeverRefusedStillWork(api);
    }

    [Fact]
    public async Task Pictures_past_the_users_limit_are_429_and_everything_else_works()
    {
        using var api = Create(o => (o.UserPhotosRefuseMegabytes, o.UserPhotosCutMegabytes) = (1, 2));
        await LoadOneMegabyteAsync(api);

        await AssertRefused(await api.Client.GetAsync(Photo()), PhotosText);

        await AssertEverythingElseWorksAsync(api);
    }

    [Fact]
    public async Task Pictures_are_refused_once_the_whole_app_has_sent_its_share_and_lists_are_not()
    {
        using var api = Create(o => o.AppRefusePhotosMegabytes = 1);
        await LoadOneMegabyteAsync(api);

        await AssertRefused(await api.Client.GetAsync(Photo()), PhotosByAppText);

        await AssertEverythingElseWorksAsync(api);
    }

    [Fact]
    public async Task Pictures_do_not_count_as_lists_and_lists_not_as_pictures()
    {
        using var api = Create(o =>
        {
            (o.UserPhotosRefuseMegabytes, o.UserListsRefuseMegabytes, o.UserOtherRefuseMegabytes) = (1, 1, 1);
        });
        await LoadOneMegabyteAsync(api);

        AddRecipe(api, "large", 1_100);
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        await AssertStatus(HttpStatusCode.TooManyRequests, api, "/api/recipes");
        await AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");
    }

    [Fact]
    public async Task Pictures_let_in_together_are_held_to_one_cut()
    {
        const int Together = 30;
        using var api = Create(o => (o.UserPhotosRefuseMegabytes, o.UserPhotosCutMegabytes) = (1, 1));
        AddRecipe(api, "r-1", 1);
        Assert.Equal(HttpStatusCode.OK, (await Put(api, Large)).StatusCode);
        using var running = new SemaphoreSlim(0);
        var finish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        api.PhotoStore.Before = _ =>
        {
            running.Release();
            return finish.Task;
        };
        var loads = Enumerable.Range(0, Together).Select(_ => Record.ExceptionAsync(() => api.Client.GetAsync(Photo()))).ToList();
        for (var i = 0; i < Together; i++)
        {
            Assert.True(await running.WaitAsync(Patience));
        }

        finish.SetResult();
        var failures = await Task.WhenAll(loads);

        Assert.InRange(failures.Count(f => f is null), 0, 10);
        Assert.InRange(Used(api), 900_000, 1_010_000);
    }
}
