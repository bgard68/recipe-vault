using System.Diagnostics.Metrics;
using System.Net;
using System.Net.Http.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Npgsql;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.PostgresUsage;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>Alone, because what these tests say the driver has read is heard by every app in this process.</summary>
[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class DriverCountCollection
{
    public const string Name = "The driver's count";
}

/// <summary>
/// That the parts are connected in the app as it ships, and not only right each by itself. The driver is stood
/// in for by a count of the same name; everything between that and the answers is the app's own.
/// </summary>
[Collection(DriverCountCollection.Name)]
public sealed class DatabaseUsageWiringTests : IDisposable
{
    private const int Megabyte = (int)DatabaseUsageOptions.BytesPerMegabyte;
    private readonly string _folder = Path.Combine(Path.GetTempPath(), "rv-wiring-" + Guid.NewGuid().ToString("N"));
    private readonly Meter _driver = new(PostgresTrafficMeter.DriverMeter);
    private readonly Counter<long> _read;
    private readonly MovableClock _clock = new(DailyByteApi.LateEvening);

    public DatabaseUsageWiringTests() => _read = _driver.CreateCounter<long>(PostgresTrafficMeter.BytesRead);

    public void Dispose()
    {
        _driver.Dispose();
        if (Directory.Exists(_folder))
        {
            Directory.Delete(_folder, recursive: true);
        }
    }

    private TestApi Api(Action<IServiceCollection>? more = null)
    {
        var api = UsageApi.Create(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(_clock);
            services.Configure<SharingOptions>(o => o.ReportEmail = SharingApi.ReportEmail);
            services.RemoveAll<ShareLinkFilter>();
            services.AddSingleton<ShareLinkFilter>();
            more?.Invoke(services);
        });
        DailyByteApi.AddRecipe(api, "r-1", 1);
        return api;
    }

    [Fact]
    public async Task What_the_driver_reads_for_nobody_counts_for_the_app_and_for_no_caller()
    {
        using var api = Api();

        _read.Add(80 * Megabyte);

        using var photo = await api.Client.GetAsync("/api/recipes/r-1/photo");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, photo.StatusCode);
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");
    }

    [Fact]
    public async Task What_a_request_makes_the_driver_read_counts_for_its_user_who_can_still_save_and_delete()
    {
        using var api = Api();
        api.Repository.BeforeList = async _ =>
        {
            // On another thread than the one that the request came in on, as the driver's reads are.
            await Task.Delay(1).ConfigureAwait(false);
            _read.Add(15 * Megabyte);
        };
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes");

        foreach (var url in new[] { "/api/recipes", "/api/recipes?q=nothing", "/api/recipes/r-1", "/api/meal-plan", "/api/deleted-recipes" })
        {
            await DailyByteApi.AssertRefused(await api.Client.GetAsync(url), DailyByteBudgetSetup.ListsMessage);
        }

        await DailyByteApi.AssertRefused(await api.Client.GetAsync("/api/recipes/r-1/photo"), DailyByteBudgetSetup.PhotosMessage);
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/auth/me");
        Assert.Equal(HttpStatusCode.Created, (await DailyByteApi.Save(api)).StatusCode);
        await DailyByteApi.AssertNeverRefusedStillWork(api);
        using var erase = new HttpRequestMessage(HttpMethod.Delete, "/api/me/data");
        erase.Headers.Add("X-Confirm-Delete-All", "delete-all-my-recipes");
        Assert.True((await api.Client.SendAsync(erase)).IsSuccessStatusCode);
        Assert.Empty(api.Repository.All);

        _clock.Advance(TimeSpan.FromHours(2));
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1/share");
    }

    /// <summary>A shared link counts for the address, and not for the user who is signed in there.</summary>
    [Fact]
    public async Task A_shared_link_counts_for_the_address()
    {
        using var api = Api();
        var token = await SharingApi.TurnOn(api);
        api.Repository.BeforeGetForUpdate = (_, _) =>
        {
            _read.Add(15 * Megabyte);
            return Task.CompletedTask;
        };
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token, "203.0.113.7")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token, "203.0.113.7")).StatusCode);

        await DailyByteApi.AssertRefused(await SharingApi.Open(api, token, "203.0.113.7"), DailyByteBudgetSetup.SharedMessage);
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token, "203.0.113.8")).StatusCode);
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes");
    }

    /// <summary>What visitors read has a part of its own, and what is read for somebody signed in is not in it.</summary>
    [Fact]
    public async Task What_visitors_read_ends_shared_links_and_nothing_else()
    {
        using var api = Api();
        var token = await SharingApi.TurnOn(api);
        api.Repository.BeforeGetForUpdate = (_, _) =>
        {
            _read.Add(20 * Megabyte);
            return Task.CompletedTask;
        };
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token, "203.0.113.7")).StatusCode);
        await DailyByteApi.AssertStatus(HttpStatusCode.OK, api, "/api/recipes/r-1");
        Assert.Equal(HttpStatusCode.OK, (await SharingApi.Open(api, token, "203.0.113.8")).StatusCode);
        await DailyByteApi.AssertRefused(await SharingApi.Open(api, token, "203.0.113.9"), DailyByteBudgetSetup.SharedMessage);

        _read.Add(40 * Megabyte);
        Assert.Equal(HttpStatusCode.NotFound, (await api.Client.GetAsync("/api/recipes/r-2/photo")).StatusCode);
    }

    /// <summary>All of these are let in by every other limit, and together they could read what is meant for everybody.</summary>
    [Fact]
    public async Task Reads_of_one_recipe_sent_together_end_at_the_limit()
    {
        using var api = Api();
        api.Repository.BeforeGetForUpdate = async (_, _) =>
        {
            await Task.Delay(50);
            _read.Add(DatabaseCost.OneRecipe);
        };

        var answers = await Task.WhenAll(Enumerable.Range(0, 60).Select(_ => api.Client.GetAsync("/api/recipes/r-1")));

        var read = answers.Count(a => a.StatusCode == HttpStatusCode.OK) * DatabaseCost.OneRecipe;
        Assert.InRange(read, 30 * Megabyte, (55 * Megabyte) - 1);
        await DailyByteApi.AssertRefused(answers.First(a => a.StatusCode != HttpStatusCode.OK), DailyByteBudgetSetup.ListsMessage);
        Assert.Equal(HttpStatusCode.Created, (await DailyByteApi.Save(api)).StatusCode);
    }

    [Fact]
    public async Task Saves_end_too_and_deletes_never()
    {
        using var api = Api();
        DailyByteApi.AddRecipe(api, "r-2", 1);
        var bytes = 29 * Megabyte;
        api.Repository.BeforeGetForUpdate = (_, _) =>
        {
            _read.Add(Interlocked.Exchange(ref bytes, 0));
            return Task.CompletedTask;
        };
        Assert.Equal(HttpStatusCode.OK, (await Edit()).StatusCode);
        bytes = 25 * Megabyte;
        Assert.Equal(HttpStatusCode.OK, (await Edit()).StatusCode);
        await DailyByteApi.AssertRefused(await api.Client.GetAsync("/api/recipes"), DailyByteBudgetSetup.ListsMessage);
        bytes = 2 * Megabyte;
        Assert.Equal(HttpStatusCode.OK, (await Edit()).StatusCode);

        // Nothing of these is done, and the answer says so.
        using var photo = new ByteArrayContent([1, 2, 3]);
        photo.Headers.ContentType = new("image/jpeg");
        var before = api.Repository.All.Count;
        await DailyByteApi.AssertRefused(await Edit(), CallerTrafficLimit.SavesMessage);
        await DailyByteApi.AssertRefused(await DailyByteApi.Save(api), CallerTrafficLimit.SavesMessage);
        await DailyByteApi.AssertRefused(await api.Client.PutAsync("/api/recipes/r-1/photo", photo), CallerTrafficLimit.SavesMessage);
        await DailyByteApi.AssertRefused(await api.Client.PostAsync("/api/recipes/r-1/share", null), CallerTrafficLimit.SavesMessage);
        await DailyByteApi.AssertRefused(await api.Client.PutAsJsonAsync("/api/shopping-list", new { items = Array.Empty<object>() }), CallerTrafficLimit.SavesMessage);
        await DailyByteApi.AssertRefused(await api.Client.DeleteAsync("/api/recipes/r-1/photo"), CallerTrafficLimit.RemovalsMessage);
        await DailyByteApi.AssertRefused(await api.Client.GetAsync("/api/recipes"), DailyByteBudgetSetup.OtherMessage);
        Assert.Equal(before, api.Repository.All.Count);

        await DailyByteApi.AssertNeverRefusedStillWork(api);
        Assert.Equal(HttpStatusCode.NoContent, (await api.Client.DeleteAsync("/api/recipes/r-1/share")).StatusCode);
        using var erase = new HttpRequestMessage(HttpMethod.Delete, "/api/me/data");
        erase.Headers.Add("X-Confirm-Delete-All", "delete-all-my-recipes");
        Assert.True((await api.Client.SendAsync(erase)).IsSuccessStatusCode);

        _clock.Advance(TimeSpan.FromHours(2));
        Assert.Equal(HttpStatusCode.Created, (await DailyByteApi.Save(api)).StatusCode);

        Task<HttpResponseMessage> Edit() => api.Client.PutAsJsonAsync("/api/recipes/r-1", new { title = "Soup", favorite = true });
    }

    /// <summary>The web app sends a save again with the same key, also when the limit has come in between.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_save_that_is_sent_again_with_its_key_is_done_once(bool savedBeforeTheLimit)
    {
        using var api = Api();
        var traffic = api.Services.GetRequiredService<CallerTraffic>();
        var before = api.Repository.All.Count;
        if (savedBeforeTheLimit)
        {
            Assert.Equal(HttpStatusCode.Created, (await Save()).StatusCode);
        }

        traffic.Add(new DatabaseCaller(DailyByteApi.Me, ByAddress: false), 55 * Megabyte);
        await DailyByteApi.AssertRefused(await Save(), CallerTrafficLimit.SavesMessage);
        await DailyByteApi.AssertRefused(await Save(), CallerTrafficLimit.SavesMessage);
        Assert.Equal(before + (savedBeforeTheLimit ? 1 : 0), api.Repository.All.Count);

        _clock.Advance(TimeSpan.FromHours(2));
        Assert.Equal(HttpStatusCode.Created, (await Save()).StatusCode);
        Assert.Equal(HttpStatusCode.Created, (await Save()).StatusCode);
        Assert.Equal(before + 1, api.Repository.All.Count);

        Task<HttpResponseMessage> Save()
        {
            var request = new HttpRequestMessage(HttpMethod.Post, "/api/recipes") { Content = JsonContent.Create(new { title = "Once" }) };
            request.Headers.Add("Idempotency-Key", "the-same-key-each-time");
            return api.Client.SendAsync(request);
        }
    }

    /// <summary>
    /// What four tabs of the web app send when they are opened and refreshed together (src: useOwnPhoto loads three
    /// photos at once, missedRecipes asks for up to ten recipes), at a database that first has to wake up.
    /// </summary>
    [Fact]
    public async Task Four_tabs_at_once_get_every_answer_from_a_slow_database()
    {
        using var api = Api();
        api.Repository.BeforeList = _ => Task.Delay(3000);
        api.Repository.BeforeGetForUpdate = (_, _) => Task.Delay(1000);
        string[] tab =
        [
            "/api/recipes", "/api/meal-plan", "/api/shopping-list", "/api/recipes/r-1/share", "/api/deleted-recipes",
            .. Enumerable.Repeat("/api/recipes/r-1/photo", 3), .. Enumerable.Repeat("/api/recipes/r-1", 10),
        ];

        var answers = await Task.WhenAll(Enumerable.Repeat(tab, 4).SelectMany(urls => urls).Select(async url =>
        {
            using var answer = await api.Client.GetAsync(url);
            return (Url: url, answer.StatusCode);
        }));

        // The recipe has no photo in this store, which is an answer as well.
        Assert.All(answers, a => Assert.Equal(a.Url.EndsWith("photo", StringComparison.Ordinal) ? HttpStatusCode.NotFound : HttpStatusCode.OK, a.StatusCode));
    }

    /// <summary>What visitors share must not be counted for the one who came first.</summary>
    [Fact]
    public async Task The_shared_list_of_public_recipes_counts_for_nobody()
    {
        using var api = Api(services => services.Configure<PublishingOptions>(o => o.OwnerUserId = DailyByteApi.Me));
        var loaded = false;
        api.PublicationStore.Before = _ =>
        {
            loaded = true;
            _read.Add(40 * Megabyte);
            return Task.CompletedTask;
        };
        var caller = new DatabaseCaller("first", ByAddress: false);

        await caller.RunAsync(async _ => await api.Services.GetRequiredService<PublicRecipeCache>().GetAsync(CancellationToken.None), null!);

        Assert.True(loaded);
        Assert.Null(api.Services.GetRequiredService<CallerTraffic>().SecondsUntilAllowed(caller));
    }

    /// <summary>With the schedule as it ships, whose next attempt would come after a minute and later after half an hour.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task The_first_call_that_the_database_answers_ends_the_outage(bool atTheStart)
    {
        var down = atTheStart;
        var reads = 0;
        using var api = UsageApi.Create(services =>
        {
            services.RemoveAll<IRecipeRepository>();
            services.AddSingleton<IRecipeRepository>(new InMemoryRecipeRepository
            {
                BeforeCount = cancellationToken =>
                {
                    Interlocked.Increment(ref reads);

                    // The database answers the attempt too, with an error, and something of it can arrive when
                    // the attempt was given up already. That must not bring on the next one.
                    _read.Add(100);
                    _ = ArrivesLateAsync();
                    return Volatile.Read(ref down) ? Task.FromException(Unavailable()) : Task.CompletedTask;
                },
            });
            services.RemoveAll<StoreCheckSchedule>();
            services.AddSingleton(StoreCheckSchedule.Postgres with { RetryDelays = [TimeSpan.Zero] });
        });
        var result = api.Services.GetRequiredService<StoreCheckResult>();
        if (!atTheStart)
        {
            await UsageApi.UntilAsync(() => result.Value == StoreCheckResult.Ok);
            Volatile.Write(ref down, true);
            api.Services.GetRequiredService<StoreFailureSignal>().Notice(Unavailable());
        }

        await UsageApi.UntilAsync(() => result.Value == StoreCheckResult.Failed);
        await Task.Delay(500);
        var before = Volatile.Read(ref reads);
        await Task.Delay(StoreAnswerSignal.BetweenAttempts + TimeSpan.FromSeconds(1));
        Assert.Equal(before, Volatile.Read(ref reads));

        Volatile.Write(ref down, false);
        _read.Add(100);

        await UsageApi.UntilAsync(() => result.Value == StoreCheckResult.Ok);
        Assert.Equal(before + 1, Volatile.Read(ref reads));
    }

    /// <summary>A database that answers everything with an error is asked at most once in ten seconds, however many requests there are.</summary>
    [Fact]
    public async Task What_is_heard_all_the_time_does_not_make_it_ask_all_the_time()
    {
        var signal = new StoreAnswerSignal(TimeProvider.System);
        using var stop = new CancellationTokenSource();
        var wait = signal.WaitAsync(TimeSpan.FromHours(1), stop.Token);
        for (var i = 0; i < 100; i++)
        {
            signal.Heard();
            await Task.Delay(10);
        }

        Assert.False(wait.IsCompleted);
        await stop.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => wait);
    }

    [Fact]
    public void The_public_recipes_are_kept_for_twelve_hours_and_not_ten_minutes()
    {
        using var api = Api();
        var upkeep = api.Services.GetRequiredService<PublicRecipeUpkeep>();
        _clock.Advance(TimeSpan.FromHours(1));
        var readAt = _clock.GetUtcNow();

        Assert.True(upkeep.MayKeep(readAt, readAt + TimeSpan.FromHours(12) - TimeSpan.FromSeconds(1)));
        Assert.False(upkeep.MayKeep(readAt, readAt + TimeSpan.FromHours(12)));
    }

    /// <summary>On App Service a change has to reach the other instance, so it has to be on the disk they share.</summary>
    [Theory]
    [InlineData("rv-api", true)]
    [InlineData("", false)]
    public void Hosted_the_marks_are_files_on_the_shared_disk(string siteName, bool files)
    {
        using var api = UsageApi.Create(services =>
        {
            var configuration = services.Last(s => s.ServiceType == typeof(IConfiguration));
            services.AddSingleton<IConfiguration>(sp => new ConfigurationBuilder()
                .AddConfiguration((IConfiguration)configuration.ImplementationFactory!(sp))
                .AddInMemoryCollection([new("WEBSITE_SITE_NAME", siteName)])
                .Build());
            services.RemoveAll<ChangeMarkFolder>();
            services.AddSingleton(new ChangeMarkFolder(_folder));
        });
        var now = DateTimeOffset.UtcNow;

        api.Services.GetRequiredService<PublicRecipeUpkeep>().MayKeep(now, now);
        api.Services.GetRequiredService<ShareLinkFilter>().LinkMade();

        string[] expected = files ? ["public-recipes.changed", "share-links.changed"] : [];
        Assert.Equal(
            expected,
            Directory.Exists(_folder) ? Directory.GetFiles(_folder).Select(file => Path.GetFileName(file)).Order(StringComparer.Ordinal) : []);
    }

    private async Task ArrivesLateAsync()
    {
        await Task.Delay(300);
        _read.Add(100);
    }

    private static RecipeStoreException Unavailable() =>
        new(RecipeStoreFailureKind.Unavailable, null, null, new PostgresException("no", "FATAL", "FATAL", "57P01"));
}
