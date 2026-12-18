using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.IdentityModel.Tokens;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Bearer tokens from Microsoft Entra External ID, validated by the real JwtBearer pipeline against
/// <see cref="FakeEntraTenant"/>. Covers what api/test/security*.test.js pinned that still applies
/// now that the framework does the key handling: signature, algorithm, issuer, audience, lifetime,
/// claim mapping, and an Entra outage surfacing as a 500 rather than "signed out".
/// </summary>
public sealed class EntraJwtTests : IDisposable
{
    private readonly FakeEntraTenant _tenant = new();

    public void Dispose() => _tenant.Dispose();

    private static async Task<HttpResponseMessage> GetMeAsync(TestApi api, string token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/auth/me");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return await api.Client.SendAsync(request);
    }

    private static async Task<JsonElement> UserOf(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        return body.GetProperty("user");
    }

    [Fact]
    public async Task A_correctly_signed_token_signs_the_user_in()
    {
        using var api = TestApi.WithEntra(_tenant);
        var expires = DateTime.UtcNow.AddHours(1);

        var user = await UserOf(await GetMeAsync(api, _tenant.Token(expires: expires)));

        Assert.Equal("user-1", user.GetProperty("userId").GetString());
        Assert.Equal("Test User", user.GetProperty("displayName").GetString());
        Assert.Equal("entra-external-id", user.GetProperty("identityProvider").GetString());
        Assert.True(user.GetProperty("isAuthenticated").GetBoolean());
        var expected = DateTimeOffset.FromUnixTimeSeconds(new DateTimeOffset(expires).ToUnixTimeSeconds());
        Assert.Equal(expected, DateTimeOffset.Parse(user.GetProperty("tokenExpiresAt").GetString()!, System.Globalization.CultureInfo.InvariantCulture));
        Assert.EndsWith(".000Z", user.GetProperty("tokenExpiresAt").GetString());
    }

    [Theory]
    [InlineData("api://test-client-id")]
    [InlineData("https://api.example.com")]
    public async Task The_api_audiences_are_accepted_too(string audience)
    {
        using var api = TestApi.WithEntra(_tenant, settings: ("Entra:ApiAudience", "https://api.example.com"));
        var response = await GetMeAsync(api, _tenant.Token(audience: audience));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task A_token_for_another_audience_is_refused()
    {
        using var api = TestApi.WithEntra(_tenant);
        var response = await GetMeAsync(api, _tenant.Token(audience: "someone-else"));
        await AssertUnauthenticated(response);
    }

    [Fact]
    public async Task A_token_from_another_issuer_is_refused()
    {
        using var api = TestApi.WithEntra(_tenant);
        var response = await GetMeAsync(api, _tenant.Token(issuer: "https://evil.example.com/tenant/v2.0"));
        await AssertUnauthenticated(response);
    }

    [Fact]
    public async Task An_expired_token_is_refused_beyond_the_sixty_second_skew()
    {
        using var api = TestApi.WithEntra(_tenant);
        await AssertUnauthenticated(await GetMeAsync(api, _tenant.Token(expires: DateTime.UtcNow.AddMinutes(-2))));
        Assert.Equal(HttpStatusCode.OK, (await GetMeAsync(api, _tenant.Token(expires: DateTime.UtcNow.AddSeconds(-20)))).StatusCode);
    }

    [Fact]
    public async Task A_token_signed_by_a_different_key_with_the_same_kid_is_refused()
    {
        using var api = TestApi.WithEntra(_tenant);
        using var other = RSA.Create(2048);
        var forged = _tenant.Token(signing: new SigningCredentials(
            new RsaSecurityKey(other) { KeyId = FakeEntraTenant.KeyId }, SecurityAlgorithms.RsaSha256));

        await AssertUnauthenticated(await GetMeAsync(api, forged));
    }

    [Fact]
    public async Task A_symmetric_HS256_token_is_refused()
    {
        using var api = TestApi.WithEntra(_tenant);
        var hmac = new SymmetricSecurityKey(RandomNumberGenerator.GetBytes(32)) { KeyId = FakeEntraTenant.KeyId };
        var token = _tenant.Token(signing: new SigningCredentials(hmac, SecurityAlgorithms.HmacSha256));

        await AssertUnauthenticated(await GetMeAsync(api, token));
    }

    [Theory]
    [InlineData("")]
    [InlineData("AQEB")]
    [InlineData("not-a-signature")]
    public async Task A_token_with_a_broken_signature_is_refused_not_an_error(string signature)
    {
        using var api = TestApi.WithEntra(_tenant);
        var parts = _tenant.Token().Split('.');
        await AssertUnauthenticated(await GetMeAsync(api, $"{parts[0]}.{parts[1]}.{signature}"));
    }

    [Fact]
    public async Task An_oversized_signature_is_refused_not_an_error()
    {
        using var api = TestApi.WithEntra(_tenant);
        var parts = _tenant.Token().Split('.');
        var huge = Base64UrlEncoder.Encode(new byte[4096]);
        await AssertUnauthenticated(await GetMeAsync(api, $"{parts[0]}.{parts[1]}.{huge}"));
    }

    [Fact]
    public async Task A_token_with_neither_oid_nor_sub_is_refused()
    {
        using var api = TestApi.WithEntra(_tenant);
        var token = _tenant.Token(new Dictionary<string, object> { ["name"] = "Nobody" });
        await AssertUnauthenticated(await GetMeAsync(api, token));
    }

    [Fact]
    public async Task Sub_is_the_user_id_when_there_is_no_oid_and_email_falls_back_to_preferred_username()
    {
        using var api = TestApi.WithEntra(_tenant);
        var token = _tenant.Token(new Dictionary<string, object>
        {
            ["sub"] = "subject-9",
            ["preferred_username"] = "cook@example.com",
        });

        var user = await UserOf(await GetMeAsync(api, token));

        Assert.Equal("subject-9", user.GetProperty("userId").GetString());
        Assert.Equal("cook@example.com", user.GetProperty("email").GetString());
        Assert.Equal("cook", user.GetProperty("displayName").GetString());
    }

    [Fact]
    public async Task Email_falls_back_to_the_first_of_emails_and_the_name_to_chef()
    {
        using var api = TestApi.WithEntra(_tenant);
        var noEmail = _tenant.Token(new Dictionary<string, object> { ["oid"] = "o" });
        var emails = _tenant.Token(new Dictionary<string, object> { ["oid"] = "o", ["emails"] = new[] { "first@example.com", "second@example.com" } });

        var anonymousName = await UserOf(await GetMeAsync(api, noEmail));
        Assert.Equal(string.Empty, anonymousName.GetProperty("email").GetString());
        Assert.Equal("Chef", anonymousName.GetProperty("displayName").GetString());

        Assert.Equal("first@example.com", (await UserOf(await GetMeAsync(api, emails))).GetProperty("email").GetString());
    }

    [Fact]
    public async Task A_malformed_bearer_token_is_anonymous_and_does_not_fall_through_to_the_bypass()
    {
        using var api = TestApi.WithEntra(_tenant, "Development", ("LocalDevAuth:Enabled", "true"));
        Assert.Equal(HttpStatusCode.OK, (await api.Client.GetAsync("/api/auth/me")).StatusCode); // control: bypass is on

        await AssertUnauthenticated(await GetMeAsync(api, "not-a-jwt"));
    }

    [Fact]
    public async Task A_bearer_token_is_ignored_when_entra_is_not_configured()
    {
        using var api = TestApi.Create("Production");
        await AssertUnauthenticated(await GetMeAsync(api, _tenant.Token()));
        Assert.Equal(0, _tenant.Requests);
    }

    [Fact]
    public async Task An_entra_metadata_outage_is_a_generic_500_not_signed_out()
    {
        _tenant.FailWith = HttpStatusCode.ServiceUnavailable;
        using var api = TestApi.WithEntra(_tenant);

        var response = await GetMeAsync(api, _tenant.Token());

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.Equal("{\"error\":\"Internal server error.\"}", await response.Content.ReadAsStringAsync());
        Assert.NotEmpty(api.ErrorLogs());
    }

    [Fact]
    public async Task An_unknown_key_id_is_401_and_cached_keys_keep_working_while_entra_is_down()
    {
        using var api = TestApi.WithEntra(_tenant);
        using var other = RSA.Create(2048);
        var unknownKid = _tenant.Token(signing: new SigningCredentials(
            new RsaSecurityKey(other) { KeyId = "rotated-away" }, SecurityAlgorithms.RsaSha256));

        Assert.Equal(HttpStatusCode.OK, (await GetMeAsync(api, _tenant.Token())).StatusCode); // caches the metadata
        await AssertUnauthenticated(await GetMeAsync(api, unknownKid));

        _tenant.FailWith = HttpStatusCode.ServiceUnavailable;
        await AssertUnauthenticated(await GetMeAsync(api, unknownKid));
        Assert.Equal(HttpStatusCode.OK, (await GetMeAsync(api, _tenant.Token())).StatusCode);
    }

    [Fact]
    public async Task Without_a_token_the_health_probe_still_answers_while_entra_is_down()
    {
        _tenant.FailWith = HttpStatusCode.ServiceUnavailable;
        using var api = TestApi.WithEntra(_tenant);

        var response = await api.Client.GetAsync("/api/health");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(0, _tenant.Requests);
    }

    private static async Task AssertUnauthenticated(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal("{\"error\":\"Authentication required.\"}", await response.Content.ReadAsStringAsync());
    }
}
