using Microsoft.AspNetCore.Diagnostics;
using RecipeVault.Application.Recipes;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// Turns any unhandled exception into a generic JSON 500. The exception (with its stack) is logged
/// here, which reaches Application Insights when it is configured; the client gets a fixed body
/// with no message, stack or URL. Expected failures (bad input, missing auth, not found) are 4xx
/// results returned by the endpoints themselves and never get here. Two exceptions are not
/// errors: a throttled or unavailable recipe store (<see cref="StoreFailure"/>) is a 429 with
/// Retry-After or a 503, logged as a warning; a request the client abandoned is answered by the
/// framework before this handler (499, Debug log, no body).
/// </summary>
internal static class GlobalExceptionHandler
{
    public static IApplicationBuilder UseRecipeVaultExceptionHandler(this IApplicationBuilder app) =>
        app.UseExceptionHandler(new ExceptionHandlerOptions
        {
            ExceptionHandler = WriteErrorAsync,

            // The handler below logs the exception itself, once, with the request it belongs to.
            SuppressDiagnosticsCallback = static _ => true,
        });

    private static async Task WriteErrorAsync(HttpContext context)
    {
        var exception = context.Features.Get<IExceptionHandlerFeature>()?.Error;
        var logger = context.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(GlobalExceptionHandler));

        // A request the client abandoned never gets here: the framework's exception handler
        // middleware answers an OperationCanceledException or IOException on an aborted request
        // itself, with 499, no body and a Debug log (pinned by StoreFailureTests).

        // Throttled or unavailable store: the store's state, not a bug, so a warning and the real
        // status. The exception itself is not logged: its text can quote request content. A
        // continuation token too long to hand out adds its sizes (ints only, never the token).
        if (StoreFailure.From(exception) is { } failure)
        {
            if (exception?.InnerException is RecipePageTokenTooLongException tooLong)
            {
                logger.LogWarning(
                    "Recipe store returned {StatusCode} in {Method} {Path} (trace {TraceId}, activity {ActivityId}): continuation token of {TokenLength} characters is over the {MaxLength}-character cap (page limit {Limit})",
                    failure.StatusCode,
                    LogSafe.Text(context.Request.Method),
                    LogSafe.Text(context.Request.Path.Value),
                    context.TraceIdentifier,
                    LogSafe.Text(failure.ActivityId),
                    tooLong.TokenLength,
                    tooLong.MaxLength,
                    tooLong.Limit);
            }
            else
            {
                logger.LogWarning(
                    "Recipe store returned {StatusCode} in {Method} {Path} (trace {TraceId}, activity {ActivityId})",
                    failure.StatusCode,
                    LogSafe.Text(context.Request.Method),
                    LogSafe.Text(context.Request.Path.Value),
                    context.TraceIdentifier,
                    LogSafe.Text(failure.ActivityId));
            }

            context.Response.StatusCode = failure.StatusCode;
            context.Response.Headers.CacheControl = "no-store";
            if (failure.StatusCode == StatusCodes.Status429TooManyRequests)
            {
                context.Response.Headers.RetryAfter = failure.RetryAfterSeconds.ToString(System.Globalization.CultureInfo.InvariantCulture);
            }

            await context.Response.WriteAsJsonAsync(new ApiError(failure.Message), context.RequestAborted);
            return;
        }

        logger.LogError(
            exception,
            "Unhandled error in {Method} {Path} (trace {TraceId})",
            LogSafe.Text(context.Request.Method),
            LogSafe.Text(context.Request.Path.Value),
            context.TraceIdentifier);

        context.Response.StatusCode = StatusCodes.Status500InternalServerError;
        context.Response.Headers.CacheControl = "no-store";
        await context.Response.WriteAsJsonAsync(new ApiError(ApiResults.InternalErrorMessage), context.RequestAborted);
    }
}
