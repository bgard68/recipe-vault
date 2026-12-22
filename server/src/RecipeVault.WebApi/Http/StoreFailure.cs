using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// A recipe-store failure that is the store's state rather than a bug, as the store reports it at
/// its boundary (<see cref="RecipeStoreException"/>): throttled (429), or unavailable -- which
/// includes timed out -- reported as 503. These are reported with their own status, so a client
/// can back off and retry, instead of as the generic 500. A batch the stores refused as too large
/// (<see cref="RecipeBatchTooLargeException"/>), or one recipe (<see cref="RecipeTooLargeException"/>),
/// is a 413. Every other exception is not a
/// <see cref="StoreFailure"/> -- including a 413 from Cosmos DB itself, which the size check
/// before every batch is there to prevent, which the store does not translate and which stays a
/// logged 500 (pinned by StoreFailureTests). This layer knows no store SDK.
/// </summary>
internal readonly record struct StoreFailure(int StatusCode, TimeSpan? RetryAfter, string? ActivityId, bool IsOneRecipe = false)
{
    public const string ThrottledMessage = "The service is busy. Please try again shortly.";
    public const string UnavailableMessage = "The service is temporarily unavailable. Please try again shortly.";

    public const string BatchTooLargeMessage =
        "This import is too large to save in one go. Split it into smaller files and import them one at a time.";

    public const string RecipeTooLargeMessage = "This recipe is too large to save. Shorten its text and try again.";

    public string Message => StatusCode switch
    {
        StatusCodes.Status429TooManyRequests => ThrottledMessage,
        StatusCodes.Status413PayloadTooLarge => IsOneRecipe ? RecipeTooLargeMessage : BatchTooLargeMessage,
        _ => UnavailableMessage,
    };

    /// <remarks>
    /// <see cref="RecipeBatchTooLargeException"/> is the stores' own refusal of a batch over
    /// <see cref="RecipeBatchLimit.MaxBatchBytes"/>, measured before anything is sent: 413, so the
    /// user splits the import (nothing was saved). It is the request's size, not a store failure,
    /// but it reaches the HTTP layer the same way and is answered alongside them.
    /// </remarks>
    public static StoreFailure? From(Exception? exception) => exception switch
    {
        RecipeStoreException store => new StoreFailure(StatusOf(store.Kind), store.RetryAfter, store.ActivityId),
        RecipeBatchTooLargeException => new StoreFailure(StatusCodes.Status413PayloadTooLarge, null, null),
        RecipeTooLargeException => new StoreFailure(StatusCodes.Status413PayloadTooLarge, null, null, IsOneRecipe: true),
        _ => null,
    };

    /// <summary>
    /// The Retry-After header value: whole seconds, rounded up, at least 1; 1 when the store gave
    /// no hint. Never 0, so a client cannot be told to retry at once into the same throttle.
    /// </summary>
    public int RetryAfterSeconds =>
        RetryAfter is { } wait && wait > TimeSpan.Zero
            ? (int)Math.Min(int.MaxValue, Math.Ceiling(wait.TotalSeconds))
            : 1;

    private static int StatusOf(RecipeStoreFailureKind kind) => kind switch
    {
        RecipeStoreFailureKind.Throttled => StatusCodes.Status429TooManyRequests,
        RecipeStoreFailureKind.Unavailable => StatusCodes.Status503ServiceUnavailable,
        _ => throw new ArgumentOutOfRangeException(nameof(kind), kind, "Unknown recipe store failure kind."),
    };
}
