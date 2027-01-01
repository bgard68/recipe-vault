using System.Globalization;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Counts for each request who it is that reads from the database, and refuses first the reads and later the
/// saves of a caller who has used up the day (<see cref="CallerTraffic"/>).
/// <para>
/// A save counts because it reads the recipe that it changes, and so does a DELETE that is not marked
/// <see cref="NeverRefused"/>, such as that of a photo. Never refused, and never kept waiting: those that are
/// marked, which is also how a link or a publication is turned off, and who is signed in, which reads nothing.
/// What those read counts all the same. There is no export here: the web app writes the file from the recipes it
/// has loaded, and only asks for the photos that the device does not have, as it does to show them.
/// </para>
/// </summary>
internal static class CallerTrafficLimit
{
    public const string TooManyAtOnceMessage = "Too much is being loaded at once. Please try again in a moment.";

    /// <summary>The web app shows this in the form, which stays open with what was typed.</summary>
    public const string SavesMessage =
        "This was not saved: you have reached today's limit for using the app. Saving works again after midnight UTC, within 24 hours. You can still delete recipes and stop sharing.";

    public const string RemovalsMessage =
        "This was not removed: you have reached today's limit for using the app. Removing it works again after midnight UTC, within 24 hours. You can still delete recipes and stop sharing.";

    private const int SecondsAfterTooMany = 2;

    private static readonly PathString SignIn = "/api/auth";

    public static async Task RunAsync(
        HttpContext context, RequestDelegate next, DailyByteKind kind, CallerTraffic traffic, DatabaseTraffic everybody, CallerTurns turns)
    {
        if (DatabaseCaller.Of(context, kind) is not { } caller)
        {
            await next(context);
            return;
        }

        if (context.GetEndpoint()?.Metadata.GetMetadata<NeverRefused>() is not null || context.Request.Path.StartsWithSegments(SignIn))
        {
            await caller.RunAsync(next, context);
            return;
        }

        var saves = !caller.ByAddress && !HttpMethods.IsGet(context.Request.Method);
        if (traffic.SecondsUntilAllowed(caller, saves) is { } seconds)
        {
            await RefuseAsync(context, seconds, MessageFor(context, caller, kind, saves, traffic));
            return;
        }

        using var turn = await turns.TakeAsync(caller, DatabaseCost.Of(context, kind), saves, context.RequestAborted);
        if (turn is null)
        {
            await RefuseAsync(context, SecondsAfterTooMany, TooManyAtOnceMessage);
            return;
        }

        // Again, because those before it may have used up the day, or the visitors' part of it.
        var refusedFor = traffic.SecondsUntilAllowed(caller, saves) ?? (caller.ByAddress ? everybody.SecondsUntilAllowed(kind) : null);
        if (refusedFor is { } left)
        {
            await RefuseAsync(context, left, MessageFor(context, caller, kind, saves, traffic));
            return;
        }

        // Given back when the answer starts: every handler has read all it needs by then, and one that is fetched
        // slowly, or not at all, must not keep others waiting. When no answer starts, the using above gives it back.
        context.Response.OnStarting(
            static held =>
            {
                ((IDisposable)held).Dispose();
                return Task.CompletedTask;
            },
            turn);
        await caller.RunAsync(next, context);
    }

    private static string MessageFor(
        HttpContext context, DatabaseCaller caller, DailyByteKind kind, bool saves, CallerTraffic traffic) => kind switch
    {
        _ when saves && HttpMethods.IsDelete(context.Request.Method) => RemovalsMessage,
        _ when saves => SavesMessage,
        DailyByteKind.Shared => DailyByteBudgetSetup.SharedMessage,

        // The two below say that saving goes on.
        _ when traffic.SecondsUntilAllowed(caller, saves: true) is not null => DailyByteBudgetSetup.OtherMessage,
        DailyByteKind.Photos => DailyByteBudgetSetup.PhotosMessage,

        _ => DailyByteBudgetSetup.ListsMessage,
    };

    private static Task RefuseAsync(HttpContext context, int seconds, string message)
    {
        context.Response.Headers.RetryAfter = seconds.ToString(CultureInfo.InvariantCulture);
        return ApiResults.Error(StatusCodes.Status429TooManyRequests, message).ExecuteAsync(context);
    }
}
