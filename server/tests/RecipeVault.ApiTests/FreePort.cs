using System.Net;
using Microsoft.AspNetCore.Mvc.Testing;

namespace RecipeVault.ApiTests;

internal static class FreePort
{
    /// <summary>
    /// On Kestrel, and a port that nobody has. UseKestrel(0) does not do that: the server then takes its default, port
    /// 5000, which two tests that run side by side cannot both have.
    /// </summary>
    public static void UseKestrelOnFreePort(this WebApplicationFactory<Program> factory) =>
        factory.UseKestrel(options => options.Listen(IPAddress.Loopback, 0));
}
