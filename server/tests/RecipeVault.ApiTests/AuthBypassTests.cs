using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Hosting;
using RecipeVault.WebApi.Auth;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Ported from api/test/auth.test.js. The local sign-in bypass needs the flag, the Development
/// environment and no Azure host, all three; and the x-ms-client-principal header is never
/// trusted, because browsers call this API directly and anyone can send it.
/// </summary>
public sealed class AuthBypassTests
{
    private static readonly string ForgedPrincipal = Convert.ToBase64String(Encoding.UTF8.GetBytes(
        """{"userId":"victim","userDetails":"victim","userRoles":["anonymous","authenticated"]}"""));

    private static async Task<HttpResponseMessage> GetMeAsync(TestApi api, bool forged = false)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/auth/me");
        if (forged)
        {
            request.Headers.Add("x-ms-client-principal", ForgedPrincipal);
        }

        return await api.Client.SendAsync(request);
    }

    [Fact]
    public async Task A_forged_x_ms_client_principal_header_is_not_trusted()
    {
        using var api = TestApi.Create(Environments.Development);
        Assert.Equal(HttpStatusCode.Unauthorized, (await GetMeAsync(api, forged: true)).StatusCode);
    }

    [Fact]
    public async Task A_forged_header_is_not_trusted_on_an_azure_host_with_entra_configured()
    {
        using var tenant = new FakeEntraTenant();
        using var api = TestApi.WithEntra(tenant, "Production", ("WEBSITE_SITE_NAME", "recipe-vault-api"));
        Assert.Equal(HttpStatusCode.Unauthorized, (await GetMeAsync(api, forged: true)).StatusCode);
    }

    [Fact]
    public async Task The_bypass_works_locally_when_the_flag_and_development_are_both_set()
    {
        using var api = TestApi.LocalDev();

        var response = await GetMeAsync(api);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("local-file", body.GetProperty("storage").GetString());
        var user = body.GetProperty("user");
        Assert.Equal("local-dev-user", user.GetProperty("userId").GetString());
        Assert.Equal("local@recipevault.localhost", user.GetProperty("email").GetString());
        Assert.Equal("Local Kitchen", user.GetProperty("displayName").GetString());
        Assert.Equal("local-dev", user.GetProperty("identityProvider").GetString());
        Assert.True(user.GetProperty("isAuthenticated").GetBoolean());
        Assert.False(user.TryGetProperty("tokenExpiresAt", out _));
    }

    [Fact]
    public async Task The_bypass_is_off_without_the_flag_in_development()
    {
        using var api = TestApi.Create(Environments.Development);
        Assert.Equal(HttpStatusCode.Unauthorized, (await GetMeAsync(api)).StatusCode);
    }

    [Theory]
    [InlineData("Production")]
    [InlineData("Staging")]
    public async Task The_bypass_is_off_outside_development_even_with_the_flag(string environment)
    {
        using var api = TestApi.Create(environment, ("LocalDevAuth:Enabled", "true"));
        Assert.Equal(HttpStatusCode.Unauthorized, (await GetMeAsync(api)).StatusCode);
    }

    [Fact]
    public async Task The_bypass_is_off_on_an_azure_host_even_with_the_flag_and_development()
    {
        using var api = TestApi.LocalDev(("WEBSITE_SITE_NAME", "recipe-vault-api"));
        Assert.Equal(HttpStatusCode.Unauthorized, (await GetMeAsync(api)).StatusCode);
    }

    [Theory]
    [InlineData(true, "true", null, true)]
    [InlineData(true, "True", "", true)]
    [InlineData(true, "false", null, false)]
    [InlineData(true, "yes", null, false)]
    [InlineData(true, null, null, false)]
    [InlineData(false, "true", null, false)]
    [InlineData(true, "true", "recipe-vault-api", false)]
    public void The_gate_needs_all_three_conditions(bool development, string? flag, string? siteName, bool expected) =>
        Assert.Equal(expected, LocalDevAuthGate.IsAllowed(development, flag, siteName));
}
