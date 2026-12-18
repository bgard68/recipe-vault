using System.Globalization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Options;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Hosting;

/// <summary>Per-caller request budgets, bound from the <c>RateLimiting</c> configuration section.</summary>
public sealed class RateLimitOptions
{
    /// <summary>Requests per minute per client address, across the whole API.</summary>
    public int PermitsPerMinute { get; set; } = 120;

    /// <summary>Imports per minute per client address (each can write up to 100 recipes).</summary>
    public int ImportsPerMinute { get; set; } = 10;
}

/// <summary>
/// Rate limiting per client address, applied before authentication.
///
/// On App Service F1 the scarce resource is the daily CPU quota: once it is spent the app is
/// stopped until the next day. Every request costs some of it, including anonymous ones and ones
/// with a bad token, so the limiter runs before sign-in is checked (token validation is the
/// expensive step) and covers the whole API, not just a few endpoints. Import gets a tighter
/// budget of its own because one import can write 100 recipes in a single Cosmos DB batch, and a
/// few in a row would use up the free tier's throughput and throttle ordinary requests.
///
/// Counters live in this process's memory, which is exact on F1 (one instance, always). On a
/// plan that scales out, each instance would enforce the budgets separately.
/// </summary>
internal static class RateLimitingSetup
{
    public const string ImportPolicy = "import";

    public const string TooManyRequestsMessage = "Too many requests. Please wait a moment and try again.";

    public static IServiceCollection AddRecipeVaultRateLimiting(this IServiceCollection services)
    {
        services.AddOptions<RateLimitOptions>()
            .BindConfiguration("RateLimiting")
            .Validate(o => o.PermitsPerMinute > 0 && o.ImportsPerMinute > 0, "RateLimiting budgets must be positive.")
            .ValidateOnStart();

        // Behind App Service every connection comes from the platform's front end, so without this
        // all callers would share one budget and one noisy client could get the whole site 429s.
        // ForwardLimit = 1 takes the RIGHTMOST X-Forwarded-For entry, the one the front end
        // appends; a client's own X-Forwarded-For only adds entries to its left, so it cannot be
        // forged to get a fresh budget. Known proxies/networks are cleared because the front end's
        // address is neither stable nor knowable. This relies on the app being reachable only
        // through App Service's front end, which is the case for an App Service web app.
        services.Configure<ForwardedHeadersOptions>(options =>
        {
            options.ForwardedHeaders = ForwardedHeaders.XForwardedFor;
            options.ForwardLimit = 1;
            options.KnownIPNetworks.Clear();
            options.KnownProxies.Clear();
        });

        services.AddRateLimiter(limiter =>
        {
            limiter.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(
                context => PerClient(context, o => o.PermitsPerMinute));
            limiter.AddPolicy(ImportPolicy, context => PerClient(context, o => o.ImportsPerMinute));
            limiter.OnRejected = (rejected, cancellationToken) =>
            {
                // Tell the caller when to come back, in the API's own { "error": "..." } shape,
                // so the frontend shows a readable message instead of a bare status code.
                if (rejected.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter))
                {
                    rejected.HttpContext.Response.Headers.RetryAfter =
                        ((int)Math.Ceiling(retryAfter.TotalSeconds)).ToString(CultureInfo.InvariantCulture);
                }

                return new ValueTask(
                    ApiResults.Error(StatusCodes.Status429TooManyRequests, TooManyRequestsMessage)
                        .ExecuteAsync(rejected.HttpContext));
            };
        });

        return services;
    }

    /// <summary>The forwarded-headers middleware, then the limiter (order matters).</summary>
    public static WebApplication UseRecipeVaultRateLimiting(this WebApplication app)
    {
        app.UseForwardedHeaders();
        app.UseRateLimiter();
        return app;
    }

    /// <summary>One fixed one-minute window per client address.</summary>
    private static RateLimitPartition<string> PerClient(HttpContext context, Func<RateLimitOptions, int> budget)
    {
        var options = context.RequestServices.GetRequiredService<IOptionsMonitor<RateLimitOptions>>().CurrentValue;
        var permits = budget(options);
        return RateLimitPartition.GetFixedWindowLimiter(
            context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = permits,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0,
            });
    }
}
