using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// What a create and an import with an <c>Idempotency-Key</c> report beyond their result: the
/// replay header, and a warning when the key could not be marked completed.
/// </summary>
internal static class KeyedWriteResponse
{
    /// <summary>
    /// The outcome's result, after marking a replay with <c>Idempotent-Replayed: true</c> (as many
    /// idempotency-key APIs do) and logging a key left pending. The log entry names the request,
    /// never the user or the key.
    /// </summary>
    public static RecipeResult<T> Report<T>(HttpContext context, IdempotentOutcome<T> outcome)
    {
        if (outcome.Replayed)
        {
            context.Response.Headers[IdempotencyKeyHeader.ReplayedHeader] = "true";
        }

        if (outcome.KeyLeftPending)
        {
            context.RequestServices.GetRequiredService<ILoggerFactory>()
                .CreateLogger(typeof(KeyedWriteResponse))
                .LogWarning(
                    "Saved, but the store could not mark the idempotency key completed in {Method} {Path} (trace {TraceId}); a repeat gets 409 until the key times out, then the saved result",
                    LogSafe.Text(context.Request.Method),
                    LogSafe.Text(context.Request.Path.Value),
                    context.TraceIdentifier);
        }

        return outcome.Result;
    }
}
