using System.Globalization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Options;
using RecipeVault.Infrastructure;
using RecipeVault.WebApi.Auth;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Hosting;

/// <summary>Endpoint metadata: answers of this endpoint have a daily budget of their own kind.</summary>
internal sealed record DailyByteLimit(DailyByteKind Kind);

/// <summary>
/// The daily byte budgets (<see cref="DailyByteBudget"/>) in the request pipeline: a meter around
/// everything, and a check once the user and the address are known.
///
/// Never refused: deletes, ending the sharing of a recipe (a delete too), and the endpoints open to
/// everyone (health, auth status), except opening a shared link and the public recipes, which have
/// budgets of their own. A request without a user goes on to its 401.
///
/// Not counted, because it never passes through here: what App Service, TLS and HTTP framing add, and
/// the server's own answers to requests it cannot read. The gap to App Service's 165 MB is for those.
/// </summary>
internal static class DailyByteBudgetSetup
{
    /// <summary>
    /// This and the three after it only while saving does work: <see cref="DailyByteBudget.Admit"/> answers
    /// with <see cref="OtherMessage"/> or <see cref="OtherByAppMessage"/> when it does not.
    /// </summary>
    public const string ListsMessage =
        "You have reached today's limit for loading recipes. It resets at midnight UTC, within 24 hours. You can still save recipes.";

    public const string ListsByAppMessage =
        "The app has reached today's limit for loading recipes. It resets at midnight UTC, within 24 hours. You can still save recipes.";

    public const string PhotosMessage =
        "You have reached today's limit for loading photos. It resets at midnight UTC, within 24 hours. You can still save recipes.";

    public const string PhotosByAppMessage =
        "The app has reached today's limit for loading photos. It resets at midnight UTC, within 24 hours. You can still save recipes.";

    public const string OtherMessage =
        "You have reached today's limit for using the app. It resets at midnight UTC, within 24 hours. You can still delete recipes and stop sharing.";

    public const string OtherByAppMessage =
        "The app has reached today's limit. It resets at midnight UTC, within 24 hours. You can still delete recipes and stop sharing.";

    /// <summary>
    /// One text whichever budget is spent (the address's, all links' or the app's), so that someone
    /// without an account learns nothing from it about how much others use.
    /// </summary>
    public const string SharedMessage =
        "Shared recipes have reached today's limit. It resets at midnight UTC, within 24 hours. Please try again after that.";

    /// <summary>One text too, for the same reason.</summary>
    public const string PublicMessage =
        "The public recipes have reached today's limit. It resets at midnight UTC, within 24 hours. Please try again after that.";

    public static IServiceCollection AddRecipeVaultDailyByteBudget(this IServiceCollection services)
    {
        services.AddOptions<DailyByteOptions>()
            .BindConfiguration(DailyByteOptions.SectionName)
            .Validate(o => o.AllPositive, "DailyBytes budgets must be positive.")
            .Validate(o => o.NoCutBelowItsRefusal, "A DailyBytes cut must not be below its refusal.")
            .ValidateOnStart();
        services.AddSingleton<DailyByteBudget>();
        return services;
    }

    /// <summary>
    /// Counts what is sent. Call before everything that can answer and before the compression, which
    /// then writes into the counted body: bytes count as they go out, compressed.
    /// </summary>
    public static WebApplication UseRecipeVaultByteMeter(this WebApplication app)
    {
        var hosted = AppServiceHost.IsHosted(app.Services.GetRequiredService<IConfiguration>());
        var options = app.Services.GetRequiredService<IOptionsMonitor<DailyByteOptions>>();
        var budget = app.Services.GetRequiredService<DailyByteBudget>();
        app.Use((context, next) => options.CurrentValue.Enabled ?? hosted ? MeterAsync(context, next, budget) : next(context));
        return app;
    }

    /// <summary>
    /// Refuses a request whose budget is spent. Call after the forwarded headers and authentication,
    /// which set the address and the user it counts by. Does nothing for a request without a meter.
    /// </summary>
    public static WebApplication UseRecipeVaultDailyByteBudget(this WebApplication app)
    {
        var budget = app.Services.GetRequiredService<DailyByteBudget>();
        app.Use((context, next) =>
        {
            if (context.Features.Get<ResponseByteMeter>() is not { } meter || CallerOf(context) is not { } caller)
            {
                return next(context);
            }

            if (budget.Admit(caller) is { } refusal)
            {
                context.Response.Headers.RetryAfter = refusal.SecondsUntilReset.ToString(CultureInfo.InvariantCulture);
                return ApiResults.Error(StatusCodes.Status429TooManyRequests, MessageFor(refusal)).ExecuteAsync(context);
            }

            meter.Caller = caller;
            return next(context);
        });
        return app;
    }

    private static async Task MeterAsync(HttpContext context, RequestDelegate next, DailyByteBudget budget)
    {
        budget.CountHeaders();
        var meter = new ResponseByteMeter(budget, context);
        context.Features.Set(meter);
        var body = context.Response.Body;

        // This replaces the whole body feature: the pipe writer and files sent go through it too.
        context.Response.Body = new MeteredResponseStream(body, meter);
        try
        {
            await next(context);

            // The server sends what a handler left unflushed in its own writer, but not in this one.
            if (context.Response.BodyWriter is { CanGetUnflushedBytes: true, UnflushedBytes: > 0 } writer)
            {
                await writer.FlushAsync(context.RequestAborted);
            }
        }
        finally
        {
            context.Response.Body = body;
        }
    }

    /// <summary>Whose budgets the request is held to; null for one that is never refused.</summary>
    private static DailyByteCaller? CallerOf(HttpContext context)
    {
        var endpoint = context.GetEndpoint();
        var kind = endpoint?.Metadata.GetMetadata<DailyByteLimit>()?.Kind ?? DailyByteKind.Other;
        if (kind is DailyByteKind.Shared or DailyByteKind.PublicRecipes or DailyByteKind.PublicPhotos)
        {
            // Open to everyone, so by address, whoever is signed in.
            return new DailyByteCaller(kind, ClientAddressKey.For(context.Connection.RemoteIpAddress), MayBeCut: true);
        }

        var method = context.Request.Method;
        var user = ClientUser.From(context.User);
        if (!user.IsAuthenticated || HttpMethods.IsDelete(method) || endpoint?.Metadata.GetMetadata<IAllowAnonymous>() is not null)
        {
            return null;
        }

        return new DailyByteCaller(kind, user.UserId, MayBeCut: HttpMethods.IsGet(method));
    }

    private static string MessageFor(DailyByteRefusal refusal) => refusal switch
    {
        { Kind: DailyByteKind.Shared } => SharedMessage,
        { Kind: DailyByteKind.PublicRecipes or DailyByteKind.PublicPhotos } => PublicMessage,
        { Kind: DailyByteKind.Lists, ByApp: false } => ListsMessage,
        { Kind: DailyByteKind.Lists } => ListsByAppMessage,
        { Kind: DailyByteKind.Photos, ByApp: false } => PhotosMessage,
        { Kind: DailyByteKind.Photos } => PhotosByAppMessage,
        { ByApp: false } => OtherMessage,
        _ => OtherByAppMessage,
    };
}
