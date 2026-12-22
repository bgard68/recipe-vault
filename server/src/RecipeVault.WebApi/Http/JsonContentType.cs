namespace RecipeVault.WebApi.Http;

/// <summary>
/// Refuses a request body that is not declared as JSON with a 415. A web page on another site can
/// send a form or <c>text/plain</c> request without a CORS preflight, but not a JSON one, so this
/// keeps such a request from being read as a recipe where no token is needed (the local development
/// sign-in bypass). An endpoint filter, so it runs after sign-in: an anonymous caller still gets
/// the 401, whatever it sent.
/// </summary>
internal static class JsonContentType
{
    public const string UnsupportedMessage = "Content-Type must be application/json.";

    /// <summary>
    /// For every endpoint that reads its body with <see cref="JsonBodyReader"/>: only
    /// <c>application/json</c> or a <c>+json</c> type, with or without parameters, gets through.
    /// </summary>
    public static RouteHandlerBuilder RequireJsonBody(this RouteHandlerBuilder route) =>
        route.AddEndpointFilter((invocation, next) =>
            invocation.HttpContext.Request.HasJsonContentType()
                ? next(invocation)
                : ValueTask.FromResult<object?>(
                    ApiResults.Error(StatusCodes.Status415UnsupportedMediaType, UnsupportedMessage)));
}
