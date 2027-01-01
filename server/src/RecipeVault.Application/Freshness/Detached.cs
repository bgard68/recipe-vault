namespace RecipeVault.Application.Freshness;

/// <summary>
/// For work that a request sets off but that is not that request's own: what it reads from the database must not
/// be counted for the caller who happened to come first, nor its time in the telemetry of that request.
/// </summary>
public static class Detached
{
    public static Task<T> Run<T>(Func<Task<T>> work)
    {
        // To hold the context back twice would be an error.
        if (ExecutionContext.IsFlowSuppressed())
        {
            return Task.Run(work);
        }

        using (ExecutionContext.SuppressFlow())
        {
            return Task.Run(work);
        }
    }

    public static Task Run(Func<Task> work) => Run(async () =>
    {
        await work();
        return true;
    });
}
