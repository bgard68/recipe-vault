using Microsoft.AspNetCore.Diagnostics;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// Turns any unhandled exception into a generic JSON 500. The exception (with its stack) is logged
/// here, which reaches Application Insights when it is configured; the client gets a fixed body
/// with no message, stack or URL. Expected failures (bad input, missing auth, not found) are 4xx
/// results returned by the endpoints themselves and never get here.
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
