namespace RecipeVault.Application.Recipes;

/// <summary>
/// Runs what has to go with a recipe once the recipe itself is deleted: its sharing, its picture. The
/// work must not be cancelled with the request: the recipe is already gone, so a caller who hangs up
/// now would only leave the rest behind.
/// </summary>
internal static class CleanUpAfterDelete
{
    /// <param name="deleted">Whether this request deleted the recipe, or found it already gone.</param>
    /// <param name="cleanUp">The work.</param>
    public static async Task RunAsync(bool deleted, Func<Task> cleanUp)
    {
        try
        {
            await cleanUp();
        }
        catch (RecipeStoreException error) when (deleted && error.Kind == RecipeStoreFailureKind.Throttled)
        {
            // Throttled is a 429, which the web app takes to mean that nothing was deleted
            // (mayHaveReachedEndpoint in src/api/retryPolicy.ts): it would call the 404 of its next
            // try somebody else's delete. Unavailable says that the work may be done, and is sent
            // again just the same, which also finishes the clean-up.
            throw new RecipeStoreException(RecipeStoreFailureKind.Unavailable, error.RetryAfter, error.ActivityId, error);
        }
    }
}
