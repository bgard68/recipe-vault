using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Xunit;
using Xunit.Abstractions;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// Alone and one after another: so that no other test's work is in what is measured, and so that FullDiskTests
/// disturbs no other test.
/// </summary>
[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class MeasuredCollection
{
    public const string Name = "Measured";
}

/// <summary>
/// What the app asks of the database when it starts and while nobody uses it. Neon's free plan counts the hours
/// the database is awake, and it falls asleep only when nothing asks it anything for five minutes.
/// </summary>
[Collection(MeasuredCollection.Name)]
public sealed class IdleAndStartTests(ITestOutputHelper output)
{
    private const string SecondsVariable = "RECIPEVAULT_IDLE_SECONDS";

    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(60);

    /// <summary>
    /// Health is asked all the while, as an uptime monitor does. The usual 30 seconds cannot see what happens
    /// every few minutes: for that, run it with RECIPEVAULT_IDLE_SECONDS=330.
    /// </summary>
    [Fact]
    public async Task An_app_that_nobody_uses_asks_the_database_nothing()
    {
        var watched = TimeSpan.FromSeconds(
            int.Parse(Environment.GetEnvironmentVariable(SecondsVariable) ?? "30", CultureInfo.InvariantCulture));
        await using var database = await TestDatabase.CreateAsync();
        await using var proxy = new FaultProxy(database.App);
        using var api = Start(proxy.App);
        await api.UntilStoreCheckAsync("ok");
        await api.GetAsync("/api/recipes", Alice);
        await api.GetAsync("/api/public/recipes");
        await Task.Delay(500);
        var (statements, connections) = (proxy.Statements, proxy.Connections);

        var clock = Stopwatch.StartNew();
        while (clock.Elapsed < watched)
        {
            await Task.Delay(1000);
            await api.GetAsync("/api/health");
            if (proxy.Statements != statements)
            {
                Assert.Fail($"After {clock.Elapsed.TotalSeconds:0} s without a user the database was asked something.");
            }
        }

        var open = await database.ValueAsync<long>(
            "SELECT count(*) FROM pg_stat_activity WHERE datname = $1 AND usename = 'recipevault_app'", database.Name);
        output.WriteLine($"{clock.Elapsed.TotalSeconds:0} s idle: {proxy.Statements - statements} statements, {proxy.Connections - connections} new connections, {open} still open");
        Assert.Equal(connections, proxy.Connections);
    }

    /// <summary>
    /// The app as a process of its own, as on the server, over a real port. Times are this machine's and only
    /// written down; what it asks of the database is the same everywhere and is held to.
    /// </summary>
    [Fact]
    public async Task A_cold_start_opens_one_connection_for_two_queries()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var proxy = new FaultProxy(database.App);
        var port = FreePort();
        var app = typeof(Program).Assembly.Location;
        var start = new ProcessStartInfo("dotnet")
        {
            ArgumentList = { app },
            WorkingDirectory = Path.GetDirectoryName(app)!,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var (name, value) in new[]
        {
            ("ASPNETCORE_ENVIRONMENT", "Development"),
            ("ASPNETCORE_URLS", $"http://127.0.0.1:{port}"),
            ("LocalDevAuth__Enabled", "true"),
            ("Database__Provider", "Postgres"),
            ("Postgres__ConnectionString", proxy.App.ConnectionString),
            ("Cosmos__Endpoint", ""),
            ("WEBSITE_SITE_NAME", ""),
            ("APPLICATIONINSIGHTS_CONNECTION_STRING", ""),

            // ASP.NET Core's own setting: it reads its keys there, finds none, and writes none to this machine. It
            // says so in the log, and the app goes on without, as it uses none.
            ("ReadOnlyDataProtectionKeyDirectory", Path.GetDirectoryName(app)!),
        })
        {
            start.Environment[name] = value;
        }

        // KeysInMemory sets it for the apps inside this process; the one started here has no such assembly.
        start.Environment.Remove("ASPNETCORE_HOSTINGSTARTUPASSEMBLIES");

        var log = new StringBuilder();
        using var client = new HttpClient { BaseAddress = new Uri($"http://127.0.0.1:{port}") };
        var clock = Stopwatch.StartNew();
        using var process = Process.Start(start)!;
        process.OutputDataReceived += (_, line) => Keep(line.Data);
        process.ErrorDataReceived += (_, line) => Keep(line.Data);
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        try
        {
            await UntilAsync(async () => await HealthAsync() is not null);
            var up = clock.Elapsed;
            await UntilAsync(async () => await HealthAsync() == "ok");
            var checkedAt = clock.Elapsed;
            await UntilAsync(() => Task.FromResult(proxy.Statements >= 5));
            await Task.Delay(500);
            var (connections, roundTrips, statements) = (proxy.Connections, proxy.RoundTrips, proxy.Statements);
            var startTrips = roundTrips;

            clock.Restart();
            using var first = await client.GetAsync("/api/recipes");
            var firstList = clock.Elapsed;
            first.EnsureSuccessStatusCode();
            var (listTrips, listStatements) = (proxy.RoundTrips - roundTrips, proxy.Statements - statements);

            roundTrips = proxy.RoundTrips;
            clock.Restart();
            using var second = await client.GetAsync("/api/recipes");
            output.WriteLine($"Answers after {up.TotalMilliseconds:0} ms; store check done after {checkedAt.TotalMilliseconds:0} ms");
            output.WriteLine($"Start-up: {connections} connections, {proxy.Connections - connections} more later; {startTrips} round trips, {statements} statements");
            output.WriteLine($"First list, with the samples added: {firstList.TotalMilliseconds:0} ms, {listTrips} round trips, {listStatements} statements");
            output.WriteLine($"Second list: {clock.Elapsed.TotalMilliseconds:0} ms, {proxy.RoundTrips - roundTrips} round trips");

            // The sign-in, the driver's look at the types, the store check's count, the pool's DISCARD ALL, and the
            // day's purge of what has expired, which follows the first call: read in the server's own log.
            Assert.Equal((1, 5L), (connections, statements));
            lock (log)
            {
                Assert.DoesNotContain(TestDatabase.Password, log.ToString(), StringComparison.Ordinal);
            }
        }
        finally
        {
            process.Kill(entireProcessTree: true);
            await process.WaitForExitAsync();
        }

        void Keep(string? line)
        {
            lock (log)
            {
                log.AppendLine(line);
            }
        }

        async Task<string?> HealthAsync()
        {
            try
            {
                using var health = await client.GetAsync("/api/health");
                return health.StatusCode == HttpStatusCode.OK ? health.Headers.GetValues("X-Store-Check").Single() : null;
            }
            catch (HttpRequestException)
            {
                // It does not listen yet, which is what this is asked for.
                return null;
            }
        }

        async Task UntilAsync(Func<Task<bool>> done)
        {
            var deadline = DateTime.UtcNow + Patience;
            while (!await done())
            {
                lock (log)
                {
                    Assert.True(DateTime.UtcNow < deadline && !process.HasExited, $"It did not happen in time. The app said:\n{log}");
                }

                await Task.Delay(10);
            }
        }
    }

    private static int FreePort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }
}
