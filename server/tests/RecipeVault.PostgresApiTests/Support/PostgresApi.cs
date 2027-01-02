using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Testing;
using Npgsql;
using RecipeVault.ApiTests;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// The whole API in process as it ships: the real Program in Production with <c>Database:Provider</c> Postgres,
/// every registration its own. Only the sign-in server and the time (<see cref="DaytimeClock"/>) are stand-ins,
/// and the log is also kept to be read. The request budgets are raised, because one test sends what a user sends
/// in an hour. Every user's id and everything they write starts with SECRET, so that
/// <see cref="AssertLogsTellNothing"/> can look for it.
/// </summary>
internal sealed class PostgresApi : IDisposable
{
    public const string Alice = "SECRET-USER-ALICE";
    public const string Bob = "SECRET-USER-BOB";

    /// <summary>The one account that may publish.</summary>
    public const string Owner = "SECRET-USER-OWNER";

    public const string Plan = """{"entries":[{"id":"e-1","date":"2027-01-04","recipeId":"seed-1","title":"SECRET-PLAN","servings":4}]}""";
    public const string Shopping = """{"items":[{"id":"i-1","amount":"2","unit":"cups","item":"SECRET-ITEM","checked":false,"sources":["SECRET-SOURCE"]}]}""";
    public const string DeleteChosen = "delete-chosen-data";
    public const string DeleteRecipes = "delete-all-my-recipes";

    private readonly FakeEntraTenant _tenant = new();
    private readonly WebApplicationFactory<Program> _factory;

    private PostgresApi(NpgsqlConnectionStringBuilder database, IEnumerable<(string Key, string? Value)> settings)
    {
        var configuration = new Dictionary<string, string?>
        {
            ["Database:Provider"] = "Postgres",
            ["Postgres:ConnectionString"] = database.ConnectionString,
            ["Cosmos:Endpoint"] = "",
            ["WEBSITE_SITE_NAME"] = "",
            ["LocalDevAuth:Enabled"] = "false",
            ["Entra:Authority"] = FakeEntraTenant.Authority,
            ["Entra:ClientId"] = FakeEntraTenant.ClientId,
            ["Entra:ApiAudience"] = "",
            ["Sharing:ReportEmail"] = "report@example.com",
            ["Publishing:OwnerUserId"] = Owner,
        };
        foreach (var budget in new[]
        {
            "PermitsPerMinute", "ImportsPerMinute", "UserPermitsPerMinute", "UserImportsPerMinute", "PhotosPerMinute", "UserPhotosPerMinute",
            "SharedPermitsPerMinute", "SharedPermitsPerMinuteInTotal", "PublicPermitsPerMinute", "PublicPermitsPerMinuteInTotal",
        })
        {
            configuration[$"RateLimiting:{budget}"] = "100000";
        }

        foreach (var (key, value) in settings)
        {
            configuration[key] = value;
        }

        _factory = new WebApplicationFactory<Program>().WithWebHostBuilder(host =>
        {
            host.UseEnvironment(Environments.Production);
            host.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(configuration));
            host.ConfigureTestServices(services =>
            {
                services.RemoveAll<TimeProvider>();
                services.AddSingleton<TimeProvider>(DaytimeClock.Instance);
                services.AddLogging(logging => logging.AddFakeLogging());
                services.Configure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, jwt => jwt.BackchannelHttpHandler = _tenant);
            });
        });
        // .NET makes the stand-in's key at its first use, and first uses at the same time can make one each. The
        // app's own first look at the tenant still comes with the first request.
        _ = _tenant.Token();
        Client = _factory.CreateClient();
    }

    public HttpClient Client { get; }

    public IServiceProvider Services => _factory.Services;

    public IReadOnlyList<FakeLogRecord> Logs => _factory.Services.GetFakeLogCollector().GetSnapshot();

    /// <summary>Started, and its store check done, so nothing of the app's own disturbs what a test counts or breaks.</summary>
    public static async Task<PostgresApi> StartAsync(TestDatabase database, params (string Key, string? Value)[] settings)
    {
        var api = Start(database.App, settings);
        await api.UntilStoreCheckAsync("ok");
        return api;
    }

    /// <summary>Started, whatever the database does.</summary>
    public static PostgresApi Start(NpgsqlConnectionStringBuilder database, params (string Key, string? Value)[] settings) =>
        new(database, settings);

    public void Dispose()
    {
        Client.Dispose();
        _factory.Dispose();
        _tenant.Dispose();
    }

    public async Task UntilStoreCheckAsync(string state)
    {
        var deadline = DateTime.UtcNow.AddSeconds(100);
        while (true)
        {
            using var health = await Client.GetAsync("/api/health");
            Assert.Equal(HttpStatusCode.OK, health.StatusCode);
            var found = Assert.Single(health.Headers.GetValues("X-Store-Check"));
            if (found == state)
            {
                return;
            }

            Assert.True(DateTime.UtcNow < deadline, $"The store check is still {found}, not {state}.");
            await Task.Delay(20);
        }
    }

    /// <summary>A user of null is nobody: no sign-in is sent.</summary>
    public Task<HttpResponseMessage> SendAsync(
        string method,
        string url,
        string? user = null,
        string? json = null,
        string? ifMatch = null,
        string? key = null,
        byte[]? photo = null,
        string? confirm = null)
    {
        var request = new HttpRequestMessage(new HttpMethod(method), url);
        if (json is not null)
        {
            request.Content = new StringContent(json, Encoding.UTF8, "application/json");
        }
        else if (photo is not null)
        {
            request.Content = new ByteArrayContent(photo);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("image/jpeg");
        }

        if (user is not null)
        {
            var token = _tenant.Token(new Dictionary<string, object> { ["oid"] = user, ["name"] = "SECRET-NAME" });
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        Add("If-Match", ifMatch);
        Add("Idempotency-Key", key);
        Add("X-Confirm-Delete-All", confirm);
        return Client.SendAsync(request);

        void Add(string name, string? value)
        {
            if (value is not null)
            {
                request.Headers.TryAddWithoutValidation(name, value);
            }
        }
    }

    /// <summary>A new recipe of the user's, with its ETag.</summary>
    public async Task<(string Id, string ETag)> CreateAsync(string user, string title = "SECRET-TITLE")
    {
        using var response = await SendAsync("POST", "/api/recipes", user, RecipeJson(title));
        var recipe = await response.JsonAsync(HttpStatusCode.Created);
        return (recipe.Text("id"), response.ETag());
    }

    public async Task<JsonElement> GetAsync(string url, string? user = null, HttpStatusCode status = HttpStatusCode.OK)
    {
        using var response = await SendAsync("GET", url, user);
        return await response.JsonAsync(status);
    }

    /// <summary>The titles of the user's recipes, sorted.</summary>
    public async Task<string[]> TitlesAsync(string user) =>
        [.. (await GetAsync("/api/recipes", user)).GetProperty("recipes").EnumerateArray().Select(r => r.Text("title")).Order(StringComparer.Ordinal)];

    public static string RecipeJson(string title) => JsonSerializer.Serialize(new
    {
        title,
        description = "SECRET-DESCRIPTION",
        category = "Dinner",
        servings = 4,
        tags = new[] { "SECRET-TAG" },
        ingredients = new[] { new { amount = "1", unit = "kg", item = "SECRET-INGREDIENT" } },
        steps = new[] { "SECRET-STEP" },
        notes = "SECRET-NOTES",
    });

    /// <summary>A picture that is right, and different for every number.</summary>
    public static byte[] Photo(byte number = 1, int bytes = 20) => TestJpeg.Make(scanBytes: bytes, seed: number);

    /// <summary>
    /// What a user wrote, their ids, the password and the connection string are in no message, no value of
    /// one and no exception. Nor is SQL, which is how a value of a statement would get there.
    /// </summary>
    public void AssertLogsTellNothing() => Assert.Empty(Secrets());

    /// <summary>The log entries that hold something they must not, as a log that keeps everything shows them.</summary>
    public IReadOnlyList<string> Secrets()
    {
        string[] secrets = ["SECRET-", TestDatabase.Password, "Password=", "recipevault.documents", "@partition"];
        return
        [
            .. Logs
                .Select(r => string.Join(
                    '\n',
                    [$"{r.Level} {r.Category}: {r.Message}", .. (r.StructuredState ?? []).Select(p => $"{p.Key}={p.Value}"), $"{r.Exception}"]))
                .Where(text => secrets.Any(secret => text.Contains(secret, StringComparison.Ordinal))),
        ];
    }
}

internal static class Answers
{
    /// <summary>The body, after checking the status; a wrong status shows the body, which says why.</summary>
    public static async Task<JsonElement> JsonAsync(this HttpResponseMessage response, HttpStatusCode status = HttpStatusCode.OK)
    {
        await response.AssertStatusAsync(status);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    public static async Task AssertStatusAsync(this HttpResponseMessage response, HttpStatusCode status) =>
        Assert.True(
            response.StatusCode == status,
            $"{(int)response.StatusCode} instead of {(int)status} for {response.RequestMessage!.Method} {response.RequestMessage.RequestUri}: {await response.Content.ReadAsStringAsync()}");

    public static string ETag(this HttpResponseMessage response) => Assert.Single(response.Headers.GetValues("ETag"));

    public static string Text(this JsonElement element, string name) => element.GetProperty(name).GetString()!;
}
