namespace RecipeVault.WebApi.Http;

/// <summary>The API's one error shape: <c>{ "error": "..." }</c>.</summary>
public sealed record ApiError(string Error);

/// <summary><see cref="ApiError"/> with which limit it was, so the web app can say what to do about it.</summary>
internal sealed record ApiLimitError(string Error, string Code);

internal static class ApiResults
{
    public const string AuthenticationRequiredMessage = "Authentication required.";
    public const string NotFoundMessage = "Recipe not found.";
    public const string InternalErrorMessage = "Internal server error.";

    public static IResult Error(int statusCode, string message) =>
        Results.Json(new ApiError(message), statusCode: statusCode);

    /// <summary>422 for a limit that has a code.</summary>
    public static IResult LimitReached(string message, string code) =>
        Results.Json(new ApiLimitError(message, code), statusCode: StatusCodes.Status422UnprocessableEntity);

    public static IResult RecipeNotFound() => Error(StatusCodes.Status404NotFound, NotFoundMessage);
}
