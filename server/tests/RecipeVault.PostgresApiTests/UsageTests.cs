using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Infrastructure.PostgresUsage;
using Xunit;
using Xunit.Abstractions;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>What keeps the app inside the allowance of a hosted PostgreSQL, against a real server and as the app's own role.</summary>
[Collection(MeasuredCollection.Name)]
public sealed class UsageTests(ITestOutputHelper output)
{
    private static string MadeUp() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static Task<HttpResponseMessage> OpenAsync(PostgresApi api, string token) =>
        api.SendAsync("POST", "/api/shared", json: JsonSerializer.Serialize(new { token }));

    [Fact]
    public async Task The_drivers_count_is_what_was_really_read()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);
        var (id, _) = await api.CreateAsync(Alice);
        (await api.SendAsync("PUT", $"/api/recipes/{id}/photo", Alice, photo: Photo(3, 60_000))).EnsureSuccessStatusCode();
        var read = 0L;
        using var meter = new PostgresTrafficMeter(bytes => Interlocked.Add(ref read, bytes));
        Assert.True(meter.IsCounting);

        for (var i = 0; i < 10; i++)
        {
            using var photo = await api.SendAsync("GET", $"/api/recipes/{id}/photo", Alice);
            await photo.AssertStatusAsync(HttpStatusCode.OK);
        }

        output.WriteLine($"10 photos of 60 kB: {Interlocked.Read(ref read)} bytes read");
        Assert.InRange(Interlocked.Read(ref read), 600_000, 660_000);
    }

    [Fact]
    public async Task The_apps_role_may_ask_for_the_size()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);

        var size = await api.Services.GetRequiredService<PostgresDatabaseSize>().ReadAsync(CancellationToken.None);

        output.WriteLine($"{size} bytes");
        Assert.InRange(size, 1_000_000, 100_000_000);
    }

    [Fact]
    public async Task Made_up_links_cost_one_statement_and_real_ones_open_at_once()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var proxy = new FaultProxy(database.App);
        using var api = Start(proxy.App);
        await api.UntilStoreCheckAsync("ok");
        var (id, _) = await api.CreateAsync(Alice);
        await (await OpenAsync(api, MadeUp())).AssertStatusAsync(HttpStatusCode.NotFound);

        using var shared = await api.SendAsync("POST", $"/api/recipes/{id}/share", Alice);
        var token = (await shared.JsonAsync()).Text("token");
        await (await OpenAsync(api, token)).AssertStatusAsync(HttpStatusCode.OK);
        Assert.Single((await api.Services.GetRequiredService<PostgresShareHashes>().ReadAsync(CancellationToken.None))!);

        // For a minute after a new link each is looked up by itself, in one small statement. Then the list is read again.
        await Task.Delay(TimeSpan.FromSeconds(61));
        await (await OpenAsync(api, MadeUp())).AssertStatusAsync(HttpStatusCode.NotFound);
        await Task.Delay(500);
        var statements = proxy.Statements;
        for (var i = 0; i < 20; i++)
        {
            await (await OpenAsync(api, MadeUp())).AssertStatusAsync(HttpStatusCode.NotFound);
        }

        Assert.Equal(statements, proxy.Statements);
        await (await OpenAsync(api, token)).AssertStatusAsync(HttpStatusCode.OK);
    }

    [Fact]
    public async Task The_links_are_found_through_the_key_and_not_by_reading_every_recipe()
    {
        await using var database = await TestDatabase.CreateAsync();
        await database.RunAsync(
            """
            INSERT INTO recipevault.documents (partition, id, doc_type, body, version, updated_at)
            SELECT 'user-' || n, 'r', 'recipe', '{}', 'v', now() FROM generate_series(1, 20000) n
            """);
        await database.RunAsync("ANALYZE recipevault.documents");

        var plan = await database.ValueAsync<string>(
            """
            EXPLAIN (FORMAT JSON) SELECT partition FROM recipevault.documents
            WHERE partition >= 'share:' AND partition < 'share;' AND id = 'x' AND (expires_at IS NULL OR expires_at > now()) LIMIT 20001
            """);

        output.WriteLine(plan);
        Assert.DoesNotContain("Seq Scan", plan, StringComparison.Ordinal);
    }
}
