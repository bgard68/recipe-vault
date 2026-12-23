namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// <c>X-Content-Type-Options: nosniff</c> on every response, so a browser never takes the API's JSON,
/// which holds text that users wrote, for a page or a script. Set as the response starts, because
/// the exception handler clears the headers set before it.
/// <para>
/// No <c>Strict-Transport-Security</c>: App Service already redirects plain HTTP (<c>httpsOnly</c> in
/// infra/main.bicep), and a browser reaches the API only from the web app's own HTTPS page, which may
/// not call plain HTTP. ASP.NET Core's <c>UseHsts</c> would also send nothing here, because it skips
/// requests that reach the app over HTTP, and App Service ends the HTTPS in front of it.
/// </para>
/// </summary>
internal static class SecurityHeaders
{
    public static IApplicationBuilder UseRecipeVaultSecurityHeaders(this IApplicationBuilder app) =>
        app.Use((context, next) =>
        {
            context.Response.OnStarting(() =>
            {
                context.Response.Headers.XContentTypeOptions = "nosniff";
                return Task.CompletedTask;
            });
            return next(context);
        });
}
