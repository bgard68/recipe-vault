using System.Net;
using System.Text;
using Microsoft.IdentityModel.Tokens;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Bearer values that are not readable tokens at all. Anyone can send them, so they must cost no more
/// than any other bad token: the caller is not signed in, and nothing is logged as an error. They used
/// to be a logged 500 on every endpoint, /api/health included.
/// </summary>
public sealed class UnreadableTokenTests : IDisposable
{
    private const string GoodHeader = """{"alg":"RS256","typ":"JWT","kid":"k1"}""";
    private const string GoodPayload = """{"oid":"user-1","scp":"recipes.access"}""";

    private readonly FakeEntraTenant _tenant = new();

    public void Dispose() => _tenant.Dispose();

    [Theory]
    [InlineData("abc.def.ghi")]
    [InlineData("a.b.c")]
    [InlineData("!!!.???.***")]
    [InlineData("..")]
    [InlineData("...")]
    [InlineData("a.b")]
    [InlineData("a.b.c.d")]
    [InlineData("a.b.c.d.e")]
    [InlineData("a.b.c.d.e.f")]
    [InlineData("abc def ghi")]
    // A readable header ({}) and five parts, as in an encrypted token: another error of the library's.
    [InlineData("e30.!.!.!.!")]
    [InlineData("e30.a.b.c.d")]
    [InlineData("e30.e30.e30.e30.e30")]
    public Task Text_that_is_no_token_is_refused_not_an_error(string token) => AssertRefusedQuietly(token);

    [Theory]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("[]")]
    [InlineData("null")]
    [InlineData("{")]
    [InlineData("""{"alg":"RS256"}{}""")]
    [InlineData("""{"alg":1}""")]
    [InlineData("""{"alg":null,"kid":[]}""")]
    [InlineData("""{"alg":"RS256","kid":{"a":1}}""")]
    public Task An_unreadable_header_is_refused_not_an_error(string header) =>
        AssertRefusedQuietly(Token(header, GoodPayload));

    [Theory]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("[]")]
    [InlineData("null")]
    [InlineData("{")]
    [InlineData("""{"exp":"soon"}""")]
    [InlineData("""{"exp":1e999}""")]
    [InlineData("""{"exp":-99999999999999999999}""")]
    [InlineData("""{"exp":99999999999999999,"nbf":99999999999999999}""")]
    [InlineData("""{"aud":{"a":1},"iss":[]}""")]
    [InlineData("""{"iss":1,"sub":true,"oid":{}}""")]
    [InlineData("""{"oid":"\ud800"}""")]
    public Task An_unreadable_payload_is_refused_not_an_error(string payload) =>
        AssertRefusedQuietly(Token(GoodHeader, payload));

    [Fact]
    public Task A_payload_nested_too_deep_is_refused_not_an_error() =>
        AssertRefusedQuietly(Token(GoodHeader, "{\"a\":" + new string('[', 500) + new string(']', 500) + "}"));

    [Fact]
    public Task Bytes_that_are_not_utf8_are_refused_not_an_error() =>
        AssertRefusedQuietly($"{Base64UrlEncoder.Encode([0x7B, 0x22, 0xFF, 0xFE, 0x22, 0x3A, 0x31, 0x7D])}.{Encode(GoodPayload)}.AQEB");

    /// <summary>An outage must stay a logged 500 for a token that could be real, and only for that.</summary>
    [Fact]
    public async Task While_entra_is_down_an_unreadable_token_is_refused_and_a_readable_one_is_a_500()
    {
        _tenant.FailWith = HttpStatusCode.ServiceUnavailable;

        await AssertRefusedQuietly("abc.def.ghi");

        using var api = TestApi.WithEntra(_tenant);
        Assert.Equal(HttpStatusCode.InternalServerError, await StatusOf(api, "/api/auth/me", _tenant.Token()));
        Assert.NotEmpty(api.ErrorLogs());
    }

    private async Task AssertRefusedQuietly(string token)
    {
        using var api = TestApi.WithEntra(_tenant);

        Assert.Equal(HttpStatusCode.Unauthorized, await StatusOf(api, "/api/auth/me", token));
        Assert.Equal(HttpStatusCode.OK, await StatusOf(api, "/api/health", token));
        Assert.Empty(api.ErrorLogs());
    }

    private static async Task<HttpStatusCode> StatusOf(TestApi api, string path, string token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        Assert.True(request.Headers.TryAddWithoutValidation("Authorization", $"Bearer {token}"));
        using var response = await api.Client.SendAsync(request);
        return response.StatusCode;
    }

    private static string Token(string header, string payload) => $"{Encode(header)}.{Encode(payload)}.AQEB";

    private static string Encode(string json) => Base64UrlEncoder.Encode(Encoding.UTF8.GetBytes(json));
}
