using System.Globalization;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.PostgresUsage;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Refuses a request whose kind has used up the day's reads from the database (<see cref="DatabaseTraffic"/>), or
/// whose caller has (<see cref="CallerTrafficLimit"/>).
/// </summary>
internal static class DatabaseTrafficLimit
{
    /// <summary>
    /// Call after authorization, so that who is not signed in gets the 401, and after the forwarded headers,
    /// which set the address. For everybody only an answer with a limit of its own (<see cref="DailyByteLimit"/>)
    /// is refused. Does nothing when the database is not PostgreSQL.
    /// </summary>
    public static WebApplication UseRecipeVaultDatabaseTrafficLimit(this WebApplication app)
    {
        if (app.Services.GetRequiredService<DatabaseChoice>().Provider != DatabaseProvider.Postgres)
        {
            return app;
        }

        // Made now, so that the start-up check's read counts too.
        if (!app.Services.GetRequiredService<PostgresTrafficMeter>().IsCounting)
        {
            app.Logger.LogError("The PostgreSQL driver does not say how many bytes it reads, so the daily limit for that does not hold");
        }

        var traffic = app.Services.GetRequiredService<DatabaseTraffic>();
        var callers = app.Services.GetRequiredService<CallerTraffic>();
        var turns = app.Services.GetRequiredService<CallerTurns>();
        app.Use((context, next) =>
        {
            var kind = context.GetEndpoint()?.Metadata.GetMetadata<DailyByteLimit>()?.Kind ?? DailyByteKind.Other;
            return traffic.SecondsUntilAllowed(kind) is { } seconds
                ? RefuseAsync(context, kind, seconds)
                : CallerTrafficLimit.RunAsync(context, next, kind, callers, traffic, turns);
        });
        return app;
    }

    /// <summary>
    /// A 503, because it is the service that cannot and not the user who asked too much. Except for a shared
    /// link: the page that opens one takes a 503 for an API that is starting and asks again for 90 seconds, and
    /// only a 429 with a long wait for a limit that is used up (shareApi.ts).
    /// </summary>
    private static Task RefuseAsync(HttpContext context, DailyByteKind kind, int seconds)
    {
        var (status, message) = kind switch
        {
            DailyByteKind.Photos => (StatusCodes.Status503ServiceUnavailable, DailyByteBudgetSetup.PhotosByAppMessage),
            DailyByteKind.Lists => (StatusCodes.Status503ServiceUnavailable, DailyByteBudgetSetup.ListsByAppMessage),
            DailyByteKind.Shared => (StatusCodes.Status429TooManyRequests, DailyByteBudgetSetup.SharedMessage),
            _ => throw new ArgumentOutOfRangeException(nameof(kind), kind, "This kind of answer is never refused."),
        };
        context.Response.Headers.RetryAfter = seconds.ToString(CultureInfo.InvariantCulture);
        return ApiResults.Error(status, message).ExecuteAsync(context);
    }
}
