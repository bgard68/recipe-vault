using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Options;
using RecipeVault.Infrastructure;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Warns, once per problem, when the forwarded-header configuration and the traffic that actually arrives
/// disagree. Both mistakes are silent otherwise; nothing fails, the rate limiter just keys on the
/// wrong thing:
/// <list type="bullet">
/// <item><c>X-Forwarded-For</c> arrives but is not trusted: every caller has the front end's
/// address, so the whole site shares one budget and one busy client gets everyone 429s.</item>
/// <item>The header is trusted on App Service but an API request arrives without it: something
/// reached the app without passing the platform's front end, and such a caller can write its own
/// <c>X-Forwarded-For</c> and get a fresh budget per request.</item>
/// </list>
/// The second is checked only on App Service (<see cref="AppServiceHost"/>): on a developer's
/// machine no proxy is expected (the Vite dev proxy does not add the header) and a forged header
/// harms nobody. It is checked only for <c>/api</c> requests, because the platform's own probes
/// (the Linux container's start-up ping, for one) go straight to the app without the header and
/// would otherwise raise it on every start.
/// Runs before the forwarded-headers middleware, which consumes the header.
/// </summary>
internal sealed partial class ProxyConfigurationCheck(
    IOptions<ForwardedHeadersOptions> forwarding,
    IConfiguration configuration,
    ILogger<ProxyConfigurationCheck> logger)
{
    private readonly string _headerName = forwarding.Value.ForwardedForHeaderName;
    private readonly bool _trusted = forwarding.Value.ForwardedHeaders.HasFlag(ForwardedHeaders.XForwardedFor);
    private readonly bool _hosted = AppServiceHost.IsHosted(configuration);
    // One once-flag per problem, so logging one never silences the other. (With the trust setting
    // fixed at start-up only one of the two can arise in a process, but the check does not rely on that.)
    private int _warnedForwardedButNotTrusted;
    private int _warnedTrustedButMissing;

    /// <summary>Inspects one request. Each problem is logged at most once.</summary>
    public void Inspect(HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        var forwarded = context.Request.Headers.ContainsKey(_headerName);
        if (forwarded && !_trusted)
        {
            WarnOnce(ref _warnedForwardedButNotTrusted, context, ForwardedButNotTrusted);
        }
        else if (!forwarded && _trusted && _hosted && context.Request.Path.StartsWithSegments("/api"))
        {
            WarnOnce(ref _warnedTrustedButMissing, context, TrustedButMissing);
        }
    }

    private const string ForwardedButNotTrusted =
        "requests carry X-Forwarded-For but forwarded headers are not enabled, so every caller has the " +
        "proxy's address and shares one rate-limit budget. Enable ForwardedHeaders.XForwardedFor " +
        "(see RateLimitingSetup) when a proxy is in front of the app.";

    private const string TrustedButMissing =
        "X-Forwarded-For is trusted but an API request arrived on App Service without it, so it did " +
        "not pass the platform's front end. A caller that can do that can forge the header and get a " +
        "fresh rate-limit budget per request. Check what can reach the app directly.";

    private void WarnOnce(ref int warned, HttpContext context, string problem)
    {
        // The plain read keeps every later request off the interlocked write; Interlocked so a
        // burst of concurrent requests logs one warning, not a page of copies.
        if (Volatile.Read(ref warned) == 0 && Interlocked.Exchange(ref warned, 1) == 0)
        {
            LogMismatch(logger, problem, LogSafe.Text(context.Request.Method), LogSafe.Text(context.Request.Path.Value));
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "Proxy configuration mismatch: {Problem} First seen on {Method} {Path}. Logged once.")]
    private static partial void LogMismatch(ILogger logger, string problem, string method, string path);
}
