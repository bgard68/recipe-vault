using System.IO.Compression;
using Microsoft.AspNetCore.ResponseCompression;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Brotli or gzip for the API's JSON responses, whichever the caller's <c>Accept-Encoding</c>
/// prefers (Brotli first when both are accepted equally). A recipe list is repetitive JSON that
/// shrinks several times over, which matters most on a slow mobile connection.
///
/// <para><b>Fastest level, on purpose.</b> App Service F1 has a daily CPU quota; the fastest
/// level keeps most of the size gain for a fraction of the CPU of the default (optimal) level.</para>
///
/// <para><b>HTTPS and BREACH.</b> Compression is enabled for HTTPS responses, which ASP.NET Core
/// leaves off by default because of BREACH: an attacker who can make a victim's browser send
/// requests that carry the victim's credentials automatically, and can put text of their choosing
/// into a response next to a secret, can recover the secret from the compressed sizes. Neither
/// half holds here. The API is signed in with a bearer token that the frontend's own script puts
/// in the <c>Authorization</c> header: there are no cookies or other ambient credentials, so a
/// request from another site is anonymous and gets back nothing of the victim's. And no response
/// carries a secret (no token, key or CSRF value); a user's recipes and profile are returned only
/// to that same signed-in user. If a cookie-authenticated endpoint, or a response that echoes a
/// token, is ever added, it must be excluded from compression (or this reasoning revisited).</para>
///
/// <para>Only <c>application/json</c> is compressed: it is all the API returns.</para>
/// </summary>
internal static class CompressionSetup
{
    public static IServiceCollection AddRecipeVaultCompression(this IServiceCollection services)
    {
        services.AddResponseCompression(options =>
        {
            options.EnableForHttps = true;
            options.Providers.Add<BrotliCompressionProvider>();
            options.Providers.Add<GzipCompressionProvider>();
            options.MimeTypes = ["application/json"];
        });
        services.Configure<BrotliCompressionProviderOptions>(o => o.Level = CompressionLevel.Fastest);
        services.Configure<GzipCompressionProviderOptions>(o => o.Level = CompressionLevel.Fastest);
        return services;
    }
}
