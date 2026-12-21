using System.Globalization;
using System.Net;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// The per-address rate-limit partition (see ClientAddressKey): IPv4 per address, IPv6 per /64,
/// an IPv4-mapped IPv6 address as the IPv4 client it is.
/// </summary>
public sealed class ClientAddressKeyTests
{
    [Theory]
    [InlineData("203.0.113.7", "203.0.113.7")]
    [InlineData("::ffff:203.0.113.7", "203.0.113.7")]
    [InlineData("2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64")]
    [InlineData("2001:db8:1:2::1", "2001:db8:1:2::/64")]
    [InlineData("2001:db8:1:3::1", "2001:db8:1:3::/64")]
    [InlineData("fe80::1%3", "fe80::/64")]
    [InlineData("::1", "::/64")]
    public void The_key_for_an_address(string address, string expected) =>
        Assert.Equal(expected, ClientAddressKey.For(IPAddress.Parse(address)));

    [Fact]
    public void An_unknown_address_has_its_own_key() =>
        Assert.Equal(ClientAddressKey.Unknown, ClientAddressKey.For(null));

    private static TestApi Api() => TestApi.LocalDev(("RateLimiting:PermitsPerMinute", "3"));

    private static Task<HttpResponseMessage> Get(TestApi api, string forwardedFor)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/health");
        request.Headers.TryAddWithoutValidation("X-Forwarded-For", forwardedFor);
        return api.Client.SendAsync(request);
    }

    [Fact]
    public async Task Fresh_ipv6_addresses_in_one_64_share_one_budget()
    {
        using var api = Api();
        // A client that picks a new interface id for every request, as privacy extensions (or a
        // caller dodging the limit) can; App Service writes an IPv6 client as [address]:port.
        for (var i = 1; i <= 3; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await Get(api, $"[2001:db8:1:2::{i.ToString("x", CultureInfo.InvariantCulture)}]:5000{i}")).StatusCode);
        }

        Assert.Equal(HttpStatusCode.TooManyRequests, (await Get(api, "2001:db8:1:2:ffff:ffff:ffff:fff0")).StatusCode);
    }

    [Fact]
    public async Task Another_ipv6_64_has_its_own_budget()
    {
        using var api = Api();
        for (var i = 0; i < 3; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await Get(api, "2001:db8:1:2::1")).StatusCode);
        }

        Assert.Equal(HttpStatusCode.OK, (await Get(api, "2001:db8:1:3::1")).StatusCode);
    }

    [Fact]
    public async Task Ipv4_clients_are_still_one_budget_per_address()
    {
        using var api = Api();
        for (var i = 0; i < 3; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await Get(api, "203.0.113.7")).StatusCode);
        }

        // Its neighbour is another client; the same client written IPv4-mapped is not.
        Assert.Equal(HttpStatusCode.OK, (await Get(api, "203.0.113.8")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Get(api, "::ffff:203.0.113.7")).StatusCode);
    }
}
