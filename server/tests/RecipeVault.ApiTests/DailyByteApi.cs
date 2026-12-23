using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>An API with the daily byte budgets on and a clock that stands still, for their tests.</summary>
internal static class DailyByteApi
{
    internal const string Me = "local-dev-user";

    /// <summary>One hour and a half second before midnight UTC.</summary>
    internal static readonly DateTimeOffset LateEvening = new(2026, 12, 22, 22, 59, 59, 500, TimeSpan.Zero);

    /// <summary>The local dev user's API, with sharing on; <paramref name="limits"/> changes the shipped budgets.</summary>
    internal static TestApi Create(Action<DailyByteOptions>? limits = null, MovableClock? clock = null) =>
        TestApi.LocalDevWith(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(clock ?? new MovableClock(LateEvening));
            services.Configure<SharingOptions>(o => o.ReportEmail = SharingApi.ReportEmail);
            services.Configure<DailyByteOptions>(o =>
            {
                o.Enabled = true;
                limits?.Invoke(o);
            });
        });

    /// <summary>
    /// Stores a recipe whose answer is a little over <paramref name="kilobytes"/> KB, also through a
    /// shared link, which shows the steps but not the notes.
    /// </summary>
    internal static void AddRecipe(TestApi api, string id, int kilobytes, string userId = Me) =>
        api.Repository.Add(InMemoryRecipeRepository.Sample(userId, id) with { Steps = [new string('s', kilobytes * 1000)] });

    internal static long Used(TestApi api) => api.Services.GetRequiredService<DailyByteBudget>().UsedByApp;

    internal static Task<HttpResponseMessage> Save(TestApi api) => api.Client.PostAsJsonAsync("/api/recipes", new { title = "Soup" });

    internal static async Task AssertStatus(HttpStatusCode expected, TestApi api, string url)
    {
        using var response = await api.Client.GetAsync(url);
        Assert.Equal(expected, response.StatusCode);
    }

    /// <summary>The 429 in the API's usual shape, with the time left until midnight UTC on the clock above.</summary>
    internal static async Task AssertRefused(HttpResponseMessage response, string message, string retryAfter = "3601")
    {
        Assert.Equal(HttpStatusCode.TooManyRequests, response.StatusCode);
        Assert.Equal(retryAfter, Assert.Single(response.Headers.GetValues("Retry-After")));
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(["error"], body.EnumerateObject().Select(p => p.Name));
        Assert.Equal(message, body.GetProperty("error").GetString());
    }

    /// <summary>What refusals must never stop: health, the auth status, and deletes, ending sharing included.</summary>
    internal static async Task AssertNeverRefusedStillWork(TestApi api)
    {
        AddRecipe(api, "to-delete", 1);
        await AssertStatus(HttpStatusCode.OK, api, "/api/health");
        await AssertStatus(HttpStatusCode.OK, api, "/api/auth/status");
        Assert.Equal(HttpStatusCode.NoContent, (await api.Client.DeleteAsync("/api/recipes/to-delete/share")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await api.Client.DeleteAsync("/api/shares")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await api.Client.DeleteAsync("/api/recipes/to-delete")).StatusCode);
    }
}

/// <summary>A clock that moves only when a test moves it.</summary>
internal sealed class MovableClock(DateTimeOffset now) : TimeProvider
{
    private long _ticks = now.UtcTicks;

    public override DateTimeOffset GetUtcNow() => new(Interlocked.Read(ref _ticks), TimeSpan.Zero);

    public void Advance(TimeSpan by) => Interlocked.Add(ref _ticks, by.Ticks);
}
