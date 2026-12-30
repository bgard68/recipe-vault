using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace RecipeVault.ApiTests;

/// <summary>
/// A stand-in Entra External ID tenant at https://login.invalid (a reserved name that never
/// resolves). It serves OIDC discovery and the JWKS to the JwtBearer handler's own backchannel,
/// so the framework's real metadata fetching, caching and token validation run against it.
/// Its RSA key is generated per instance; nothing is committed.
/// </summary>
internal sealed class FakeEntraTenant : HttpMessageHandler
{
    public const string Authority = "https://login.invalid/tenant/v2.0";
    public const string ClientId = "test-client-id";
    public const string KeyId = "k1";
    private const string JwksUri = "https://login.invalid/tenant/discovery/v2.0/keys";

    public RSA Key { get; } = RSA.Create(2048);

    /// <summary>When set, every metadata request fails with this status (an Entra outage).</summary>
    public HttpStatusCode? FailWith { get; set; }

    /// <summary>When set, no metadata request is ever answered; each ends only when its caller gives up.</summary>
    public bool NeverAnswers { get; set; }

    public int Requests { get; private set; }

    /// <summary>The delegated scope a real access token for the API carries (the API's default).</summary>
    public const string ApiScope = "recipes.access";

    /// <summary>
    /// A signed token. Like a real access token for the API it carries <paramref name="scope"/> as
    /// its <c>scp</c> claim, unless <paramref name="claims"/> sets <c>scp</c> itself or
    /// <paramref name="scope"/> is null (an ID-token-shaped token, with no <c>scp</c> at all).
    /// </summary>
    public string Token(
        IDictionary<string, object>? claims = null,
        string audience = ClientId,
        string issuer = Authority,
        DateTime? expires = null,
        SigningCredentials? signing = null,
        string? scope = ApiScope)
    {
        var expiry = expires ?? DateTime.UtcNow.AddHours(1);
        claims = new Dictionary<string, object>(claims ?? new Dictionary<string, object> { ["oid"] = "user-1", ["name"] = "Test User" });
        if (scope is not null)
        {
            claims.TryAdd("scp", scope);
        }

        var descriptor = new SecurityTokenDescriptor
        {
            Issuer = issuer,
            Audience = audience,
            IssuedAt = expiry.AddHours(-2),
            NotBefore = expiry.AddHours(-2),
            Expires = expiry,
            Claims = claims,
            SigningCredentials = signing ?? new SigningCredentials(new RsaSecurityKey(Key) { KeyId = KeyId }, SecurityAlgorithms.RsaSha256),
        };
        return new JsonWebTokenHandler { SetDefaultTimesOnTokenCreation = false }.CreateToken(descriptor);
    }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        Requests++;
        if (NeverAnswers)
        {
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
        }

        if (FailWith is { } status)
        {
            return new HttpResponseMessage(status);
        }

        var url = request.RequestUri!.ToString();
        object body = url switch
        {
            Authority + "/.well-known/openid-configuration" => new Dictionary<string, object>
            {
                ["issuer"] = Authority,
                ["jwks_uri"] = JwksUri,
                ["id_token_signing_alg_values_supported"] = new[] { "RS256" },
            },
            JwksUri => new { keys = new[] { PublicJwk() } },
            _ => throw new InvalidOperationException($"Unexpected metadata request: {url}"),
        };

        return new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json"),
        };
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            Key.Dispose();
        }

        base.Dispose(disposing);
    }

    private Dictionary<string, string> PublicJwk()
    {
        var parameters = Key.ExportParameters(includePrivateParameters: false);
        return new Dictionary<string, string>
        {
            ["kty"] = "RSA",
            ["use"] = "sig",
            ["alg"] = "RS256",
            ["kid"] = KeyId,
            ["n"] = Base64UrlEncoder.Encode(parameters.Modulus),
            ["e"] = Base64UrlEncoder.Encode(parameters.Exponent),
        };
    }
}
