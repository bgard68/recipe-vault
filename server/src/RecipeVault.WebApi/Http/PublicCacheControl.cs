namespace RecipeVault.WebApi.Http;

/// <summary>
/// Endpoint metadata: the answer is the same for everybody, so it may be stored as <paramref name="Value"/>
/// says. Every other answer under <c>/api</c> is <c>no-store</c>, and so are this endpoint's own refusals
/// and failures: a stored 404 or 503 would outlive its reason.
/// </summary>
internal sealed record PublicCacheControl(string Value)
{
    private const string NoStore = "no-store";

    /// <summary>The <c>Cache-Control</c> of an answer under <c>/api</c>, for when its status is known.</summary>
    public static string For(HttpContext context) =>
        context.Response.StatusCode is StatusCodes.Status200OK or StatusCodes.Status304NotModified
            ? context.GetEndpoint()?.Metadata.GetMetadata<PublicCacheControl>()?.Value ?? NoStore
            : NoStore;
}
