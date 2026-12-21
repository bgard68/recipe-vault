using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Testing;
using Microsoft.Extensions.Options;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The warning for forwarded-header configuration that disagrees with the traffic (see
/// ProxyConfigurationCheck). Both mistakes are silent in production, so the warning is the feature.
/// </summary>
public sealed class ProxyConfigurationCheckTests
{
    private static (ProxyConfigurationCheck Check, FakeLogger<ProxyConfigurationCheck> Log) Check(bool trusted, bool hosted)
    {
        var forwarding = new ForwardedHeadersOptions
        {
            ForwardedHeaders = trusted ? ForwardedHeaders.XForwardedFor : ForwardedHeaders.None,
        };
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["WEBSITE_SITE_NAME"] = hosted ? "recipe-vault-api" : "" })
            .Build();
        var log = new FakeLogger<ProxyConfigurationCheck>();
        return (new ProxyConfigurationCheck(Options.Create(forwarding), configuration, log), log);
    }

    private static DefaultHttpContext Request(bool forwarded, string path = "/api/recipes")
    {
        var context = new DefaultHttpContext();
        context.Request.Method = "GET";
        context.Request.Path = path;
        if (forwarded)
        {
            context.Request.Headers["X-Forwarded-For"] = "203.0.113.9:50000";
        }

        return context;
    }

    private static IReadOnlyList<FakeLogRecord> Warnings(FakeLogger<ProxyConfigurationCheck> log) =>
        log.Collector.GetSnapshot().Where(r => r.Level == LogLevel.Warning).ToList();

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Warns_when_x_forwarded_for_arrives_but_is_not_trusted(bool hosted)
    {
        var (check, log) = Check(trusted: false, hosted);

        check.Inspect(Request(forwarded: true));

        // The outage case: every caller has the proxy's address and shares one budget.
        Assert.Contains("shares one rate-limit budget", Assert.Single(Warnings(log)).Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Warns_when_trusted_on_app_service_but_an_api_request_arrives_without_it()
    {
        var (check, log) = Check(trusted: true, hosted: true);

        check.Inspect(Request(forwarded: false));

        // The security case: something reached the app without the front end and could forge it.
        Assert.Contains("forge", Assert.Single(Warnings(log)).Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("/")]
    [InlineData("/robots933456.txt")]
    public void Platform_probes_outside_the_api_do_not_raise_it(string path)
    {
        var (check, log) = Check(trusted: true, hosted: true);

        check.Inspect(Request(forwarded: false, path));

        Assert.Empty(Warnings(log));
    }

    [Fact]
    public void A_missing_header_is_expected_on_a_developer_machine()
    {
        var (check, log) = Check(trusted: true, hosted: false);

        check.Inspect(Request(forwarded: false));

        Assert.Empty(Warnings(log));
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, false)]
    public void Quiet_when_the_setting_matches_the_traffic(bool trusted, bool forwarded)
    {
        var (check, log) = Check(trusted, hosted: true);

        check.Inspect(Request(forwarded));

        Assert.Empty(Warnings(log));
    }

    [Fact]
    public void Warns_once_however_much_traffic_arrives()
    {
        var (check, log) = Check(trusted: false, hosted: true);

        Parallel.For(0, 50, _ => check.Inspect(Request(forwarded: true)));
        check.Inspect(Request(forwarded: true));

        Assert.Single(Warnings(log));
    }

    [Fact]
    public void The_missing_header_warning_is_also_logged_once_however_much_traffic_arrives()
    {
        var (check, log) = Check(trusted: true, hosted: true);

        Parallel.For(0, 50, _ => check.Inspect(Request(forwarded: false)));
        check.Inspect(Request(forwarded: false, path: "/api/recipes/other"));

        Assert.Contains("forge", Assert.Single(Warnings(log)).Message, StringComparison.Ordinal);
    }

    [Fact]
    public void The_request_path_in_the_warning_cannot_forge_a_log_line()
    {
        var (check, log) = Check(trusted: false, hosted: false);

        check.Inspect(Request(forwarded: true, path: "/api/x\r\nWARN forged\u2028entry"));

        var message = Assert.Single(Warnings(log)).Message;
        Assert.DoesNotContain('\r', message);
        Assert.DoesNotContain('\n', message);
        Assert.DoesNotContain('\u2028', message);
        Assert.Contains("/api/x__WARN forged_entry", message, StringComparison.Ordinal);
    }

    private static async Task<IReadOnlyList<FakeLogRecord>> HostedAppWarnings(string? forwardedFor)
    {
        // TestApi supplies its own stores, so a hosted instance starts without Cosmos DB here.
        using var api = TestApi.Create("Production", ("WEBSITE_SITE_NAME", "recipe-vault-api"));
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/health");
        if (forwardedFor is not null)
        {
            request.Headers.TryAddWithoutValidation("X-Forwarded-For", forwardedFor);
        }

        await api.Client.SendAsync(request);
        return api.Logs.GetSnapshot()
            .Where(r => r.Category == typeof(ProxyConfigurationCheck).FullName && r.Level == LogLevel.Warning)
            .ToList();
    }

    [Fact]
    public async Task The_app_on_app_service_is_quiet_for_traffic_through_the_front_end()
    {
        // Also pins the order: the check sees the header before the forwarded-headers middleware
        // consumes it, or this request would look like one that bypassed the front end.
        Assert.Empty(await HostedAppWarnings("203.0.113.9:50000"));
    }

    [Fact]
    public async Task The_app_on_app_service_warns_for_an_api_request_that_bypassed_the_front_end()
    {
        Assert.Single(await HostedAppWarnings(forwardedFor: null));
    }
}
