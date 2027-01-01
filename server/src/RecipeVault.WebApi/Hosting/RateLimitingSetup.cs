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

    /// <summary>
    /// Recipe lists (<c>GET /api/recipes</c>, paged or not) one signed-in user may have running at
    /// the same moment. The web app loads its pages one after another, so it uses one per open tab;
    /// four leaves room for several tabs or devices, or a load given up on but still finishing here.
    /// </summary>
    public int UserConcurrentLists { get; set; } = 4;

    /// <summary>
    /// Updates (<c>PUT /api/recipes/{id}</c>) one signed-in user may have running at the same
    /// moment. In each tab the web app has at most one form save and one favorite or rating change
    /// per recipe in flight, but changes to different recipes do overlap: someone clicking through
    /// the hearts three times a second while the store waits out a 5-second throttle has 15, and a
    /// form save makes 16. One refused anyway is sent again by the web app after a second.
    /// Saves of the meal plan and the shopping list count here too.
    /// </summary>
    public int UserConcurrentUpdates { get; set; } = 16;

    /// <summary>
    /// Pictures saved (<c>PUT /api/recipes/{id}/photo</c>) per minute per client address. Each is up to
    /// 100 KB written to the store in one go, so a hundred at once, as after an import, would take the
    /// free tier's throughput from everybody.
    /// </summary>
    public int PhotosPerMinute { get; set; } = 30;

    /// <summary>Pictures saved per minute per signed-in user, whatever addresses they come from.</summary>
    public int UserPhotosPerMinute { get; set; } = 30;

    /// <summary>Shared links opened (<c>POST /api/shared</c>) per minute per client address.</summary>
    public int SharedPermitsPerMinute { get; set; } = 30;

    /// <summary>
    /// Shared links opened per minute by everyone together. Opening one needs no sign-in, so this is
    /// what bounds the database reads that many addresses at once can cause.
    /// </summary>
    public int SharedPermitsPerMinuteInTotal { get; set; } = 120;

    /// <summary>
    /// Public recipes and their pictures (<c>/api/public</c>) per minute per client address. Opening the
    /// demo asks for the list once and for the pictures on screen, at most 20.
    /// </summary>
    public int PublicPermitsPerMinute { get; set; } = 60;

    /// <summary>The same by everyone together. They are answered from memory, so this bounds CPU time, not database reads.</summary>
    public int PublicPermitsPerMinuteInTotal { get; set; } = 600;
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
/// The recipe list also has a cap on how many one user runs at once, on top of the budgets: a list
/// without <c>limit</c> reads and serializes every recipe the user has, so a minute's budget of
/// them sent together would hold that many full lists in memory at the same moment. An update has
/// one too, because its body may be up to 1 MiB and is held in memory while it is read and saved.
///
/// Counters live in this process's memory, which is exact on F1 (one instance, always). On a
/// plan that scales out, each instance would enforce the budgets separately.
/// </summary>
internal static class RateLimitingSetup
{
    public const string ImportPolicy = "import";

    /// <summary>At most <see cref="RateLimitOptions.UserConcurrentLists"/> lists at once per signed-in user.</summary>
    public const string ListPolicy = "list";

    /// <summary>At most <see cref="RateLimitOptions.UserConcurrentUpdates"/> updates at once per signed-in user.</summary>
    public const string UpdatePolicy = "update";

    /// <summary>Saving pictures: <see cref="RateLimitOptions.PhotosPerMinute"/>, then <see cref="RateLimitOptions.UserPhotosPerMinute"/>.</summary>
    public const string PhotoPolicy = "photo";

    /// <summary>
    /// Opening a shared link: <see cref="RateLimitOptions.SharedPermitsPerMinute"/> per address in the
    /// first limiter, then <see cref="RateLimitOptions.SharedPermitsPerMinuteInTotal"/> for the whole
    /// app in the second, so requests refused for their address do not use up everyone's budget.
    /// </summary>
    public const string SharedPolicy = "shared";

    /// <summary>
    /// Public recipes, in the same two steps: <see cref="RateLimitOptions.PublicPermitsPerMinute"/>, then
    /// <see cref="RateLimitOptions.PublicPermitsPerMinuteInTotal"/>.
    /// </summary>
    public const string PublicPolicy = "public";

    /// <summary>
    /// Retry-After when the limiter gives no time of its own: a concurrency cap frees up as soon as
    /// a running request ends, so one second, the shortest wait the header can ask for.
    /// </summary>
    private const string RetryAfterSecondsWithoutHint = "1";

    public const string TooManyRequestsMessage = "Too many requests. Please wait a moment and try again.";

    public static IServiceCollection AddRecipeVaultRateLimiting(this IServiceCollection services)
    {
        services.AddOptions<RateLimitOptions>()
            .BindConfiguration("RateLimiting")
            .Validate(
                o => o.PermitsPerMinute > 0 && o.ImportsPerMinute > 0 && o.UserPermitsPerMinute > 0 && o.UserImportsPerMinute > 0
                    && o.UserConcurrentLists > 0 && o.UserConcurrentUpdates > 0
                    && o.PhotosPerMinute > 0 && o.UserPhotosPerMinute > 0
                    && o.SharedPermitsPerMinute > 0 && o.SharedPermitsPerMinuteInTotal > 0
                    && o.PublicPermitsPerMinute > 0 && o.PublicPermitsPerMinuteInTotal > 0,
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
            limiter.AddPolicy(PhotoPolicy, context => PerClient(context, o => o.PhotosPerMinute));
            limiter.AddPolicy(SharedPolicy, context => PerClient(context, o => o.SharedPermitsPerMinute));
            limiter.AddPolicy(PublicPolicy, context => PerClient(context, o => o.PublicPermitsPerMinute));

            // The list's and the update's caps are per user only, applied after sign-in; named here
            // because the middleware throws on an endpoint whose policy its options lack.
            limiter.AddPolicy(ListPolicy, _ => RateLimitPartition.GetNoLimiter(string.Empty));
            limiter.AddPolicy(UpdatePolicy, _ => RateLimitPartition.GetNoLimiter(string.Empty));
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
    /// <see cref="ImportPolicy"/>, <see cref="ListPolicy"/>, <see cref="UpdatePolicy"/>,
    /// <see cref="PhotoPolicy"/>, and <see cref="SharedPolicy"/> and <see cref="PublicPolicy"/> (each one
    /// budget for everyone, whoever is signed in), because the limiter middleware throws on an endpoint that names a policy its options lack.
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
        perUser.AddPolicy(PhotoPolicy, context => PerUser(context, o => o.UserPhotosPerMinute));
        perUser.AddPolicy(ListPolicy, context => ConcurrentPerUser(context, o => o.UserConcurrentLists));
        perUser.AddPolicy(UpdatePolicy, context => ConcurrentPerUser(context, o => o.UserConcurrentUpdates));
        perUser.AddPolicy(SharedPolicy, context => FixedWindow(context, string.Empty, o => o.SharedPermitsPerMinuteInTotal));
        perUser.AddPolicy(PublicPolicy, context => FixedWindow(context, string.Empty, o => o.PublicPermitsPerMinuteInTotal));
        app.UseRateLimiter(perUser);
        return app;
    }

    /// <summary>
    /// The 429 for either limiter: when to come back, in the API's own { "error": "..." } shape,
    /// so the frontend shows a readable message instead of a bare status code.
    /// </summary>
    private static ValueTask RejectAsync(OnRejectedContext rejected, CancellationToken cancellationToken)
    {
        rejected.HttpContext.Response.Headers.RetryAfter =
            rejected.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter)
                ? ((int)Math.Ceiling(retryAfter.TotalSeconds)).ToString(CultureInfo.InvariantCulture)
                : RetryAfterSecondsWithoutHint;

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

    /// <summary>
    /// Requests of one policy (lists, updates) running at once per signed-in user; each policy
    /// counts its own. One over the cap is refused before its body is read, not queued, so it holds
    /// nothing while it waits. Anonymous requests have nothing to run (a 401 follows).
    /// </summary>
    private static RateLimitPartition<string> ConcurrentPerUser(HttpContext context, Func<RateLimitOptions, int> cap)
    {
        var user = ClientUser.From(context.User);
        if (!user.IsAuthenticated)
        {
            return RateLimitPartition.GetNoLimiter(string.Empty);
        }

        var permits = cap(Options(context));
        return RateLimitPartition.GetConcurrencyLimiter(
            user.UserId,
            _ => new ConcurrencyLimiterOptions { PermitLimit = permits, QueueLimit = 0 });
    }

    private static RateLimitOptions Options(HttpContext context) =>
        context.RequestServices.GetRequiredService<IOptionsMonitor<RateLimitOptions>>().CurrentValue;

    private static RateLimitPartition<string> FixedWindow(HttpContext context, string key, Func<RateLimitOptions, int> budget)
    {
        var permits = budget(Options(context));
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
