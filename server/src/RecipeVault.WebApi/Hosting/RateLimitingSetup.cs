using System.Globalization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Options;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Hosting;

/// <summary>Per-caller request budgets, bound from the <c>RateLimiting</c> configuration section.</summary>
public sealed class RateLimitOptions
{
    /// <summary>Requests per minute per client address, across the whole API.</summary>
    public int PermitsPerMinute { get; set; } = 120;

    /// <summary>Imports per minute per client address (each can write up to 100 recipes).</summary>
    public int ImportsPerMinute { get; set; } = 10;

    /// <summary>
    /// Requests per minute per signed-in user, whatever addresses they come from. The same as the
    /// per-address budget: one person in one browser is held to exactly what they were before, and
    /// one account spread over many addresses gets no more than that.
    /// </summary>
    public int UserPermitsPerMinute { get; set; } = 120;

    /// <summary>Imports per minute per signed-in user, whatever addresses they come from.</summary>
    public int UserImportsPerMinute { get; set; } = 10;
}

/// <summary>
/// Rate limiting per client address, applied before authentication, and per signed-in user,
/// applied after it.
///
/// On App Service F1 the scarce resource is the daily CPU quota: once it is spent the app is
/// stopped until the next day. Every request costs some of it, including anonymous ones and ones
/// with a bad token, so the limiter runs before sign-in is checked (token validation is the
/// expensive step) and covers the whole API, not just a few endpoints. Import gets a tighter
/// budget of its own because one import can write 100 recipes in a single Cosmos DB batch, and a
/// few in a row would use up the free tier's throughput and throttle ordinary requests.
///
/// A second limiter runs after authentication with the same two budgets per signed-in user (the
/// <see cref="ClientUser"/> id), so one account spread over many addresses is bounded too. A
/// request is served only if both its address and its user have budget left. Anonymous requests
/// have no user and are held to the address budget alone. The user id is only a partition key in
/// memory; it is never logged.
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
            .Validate(
                o => o.PermitsPerMinute > 0 && o.ImportsPerMinute > 0 && o.UserPermitsPerMinute > 0 && o.UserImportsPerMinute > 0,
                "RateLimiting budgets must be positive.")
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

        // Says so, once, if the traffic that arrives does not match the setting above.
        services.AddSingleton<ProxyConfigurationCheck>();

        services.AddRateLimiter(limiter =>
        {
            limiter.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(
                context => PerClient(context, o => o.PermitsPerMinute));
            limiter.AddPolicy(ImportPolicy, context => PerClient(context, o => o.ImportsPerMinute));
            limiter.OnRejected = RejectAsync;
        });

        return services;
    }

    /// <summary>
    /// The proxy configuration check, the forwarded-headers middleware, then the per-address
    /// limiter (order matters: the check must see X-Forwarded-For before the middleware consumes
    /// it). Call before authentication.
    /// </summary>
    public static WebApplication UseRecipeVaultRateLimiting(this WebApplication app)
    {
        var proxyCheck = app.Services.GetRequiredService<ProxyConfigurationCheck>();
        app.Use((context, next) =>
        {
            proxyCheck.Inspect(context);
            return next(context);
        });
        app.UseForwardedHeaders();
        app.UseRateLimiter();
        return app;
    }

    /// <summary>
    /// The per-user limiter. Call after authentication, which sets the user it partitions by.
    /// Its own options instance, so it has its own counters; it must also define
    /// <see cref="ImportPolicy"/>, because the limiter middleware throws on an endpoint that names
    /// a policy its options lack.
    /// </summary>
    public static WebApplication UseRecipeVaultPerUserRateLimiting(this WebApplication app)
    {
        var perUser = new RateLimiterOptions
        {
            GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(
                context => PerUser(context, o => o.UserPermitsPerMinute)),
            OnRejected = RejectAsync,
        };
        perUser.AddPolicy(ImportPolicy, context => PerUser(context, o => o.UserImportsPerMinute));
        app.UseRateLimiter(perUser);
        return app;
    }

    /// <summary>
    /// The 429 for either limiter: when to come back, in the API's own { "error": "..." } shape,
    /// so the frontend shows a readable message instead of a bare status code.
    /// </summary>
    private static ValueTask RejectAsync(OnRejectedContext rejected, CancellationToken cancellationToken)
    {
        if (rejected.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter))
        {
            rejected.HttpContext.Response.Headers.RetryAfter =
                ((int)Math.Ceiling(retryAfter.TotalSeconds)).ToString(CultureInfo.InvariantCulture);
        }

        return new ValueTask(
            ApiResults.Error(StatusCodes.Status429TooManyRequests, TooManyRequestsMessage)
                .ExecuteAsync(rejected.HttpContext));
    }

    /// <summary>One fixed one-minute window per client (an IPv6 client per /64, see <see cref="ClientAddressKey"/>).</summary>
    private static RateLimitPartition<string> PerClient(HttpContext context, Func<RateLimitOptions, int> budget) =>
        FixedWindow(context, ClientAddressKey.For(context.Connection.RemoteIpAddress), budget);

    /// <summary>
    /// One fixed one-minute window per signed-in user, keyed by the same id the endpoints use
    /// (<see cref="ClientUser.From"/>); no limit here for anonymous requests.
    /// </summary>
    private static RateLimitPartition<string> PerUser(HttpContext context, Func<RateLimitOptions, int> budget)
    {
        var user = ClientUser.From(context.User);
        return user.IsAuthenticated
            ? FixedWindow(context, user.UserId, budget)
            : RateLimitPartition.GetNoLimiter(string.Empty);
    }

    private static RateLimitPartition<string> FixedWindow(HttpContext context, string key, Func<RateLimitOptions, int> budget)
    {
        var options = context.RequestServices.GetRequiredService<IOptionsMonitor<RateLimitOptions>>().CurrentValue;
        var permits = budget(options);
        return RateLimitPartition.GetFixedWindowLimiter(
            key,
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = permits,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0,
            });
    }
}
