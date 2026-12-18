namespace RecipeVault.WebApi.Http;

/// <summary>The API's one error shape: <c>{ "error": "..." }</c>.</summary>
public sealed record ApiError(string Error);

internal static class ApiResults
{
    public const string AuthenticationRequiredMessage = "Authentication required.";
    public const string NotFoundMessage = "Recipe not found.";
    public const string InternalErrorMessage = "Internal server error.";

    public static IResult Error(int statusCode, string message) =>
        Results.Json(new ApiError(message), statusCode: statusCode);

    public static IResult AuthenticationRequired() => Error(StatusCodes.Status401Unauthorized, AuthenticationRequiredMessage);

    public static IResult RecipeNotFound() => Error(StatusCodes.Status404NotFound, NotFoundMessage);
}
