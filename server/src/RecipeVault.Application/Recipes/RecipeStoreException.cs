namespace RecipeVault.Application.Recipes;

/// <summary>Why the recipe store could not serve a call, when that is the store's state rather than a bug.</summary>
public enum RecipeStoreFailureKind
{
    /// <summary>The store is throttling: retry after <see cref="RecipeStoreException.RetryAfter"/>.</summary>
    Throttled,

    /// <summary>The store is unavailable or did not answer in time: retry later.</summary>
    Unavailable,
}

/// <summary>
/// A recipe-store failure that is the store's state rather than a bug: throttled, or unavailable
/// (which includes not answering in time). Each store translates its own failures into this at its
/// boundary, so the layers above never see a store's SDK types. The message holds the kind only;
/// the store's own exception, kept as <see cref="Exception.InnerException"/>, can quote user
/// content and is never shown to a client.
/// </summary>
public sealed class RecipeStoreException : Exception
{
    public RecipeStoreException(RecipeStoreFailureKind kind, TimeSpan? retryAfter, string? activityId, Exception innerException)
        : base($"The recipe store is {(kind == RecipeStoreFailureKind.Throttled ? "throttling requests" : "unavailable")}.", innerException)
    {
        Kind = kind;
        RetryAfter = retryAfter;
        ActivityId = activityId;
    }

    public RecipeStoreFailureKind Kind { get; }

    /// <summary>How long the store asked the caller to wait, when it said; usually only for <see cref="RecipeStoreFailureKind.Throttled"/>.</summary>
    public TimeSpan? RetryAfter { get; }

    /// <summary>The store's id for the failed request, for matching a log entry to the store's own diagnostics.</summary>
    public string? ActivityId { get; }

    /// <summary>
    /// The app got no credential to ask the store with. Unlike an outage this may well not pass by
    /// itself (a broken identity setup looks like this), so it is reported as an error.
    /// </summary>
    public bool CredentialFailed { get; init; }
}
