using System.Net;
using System.Net.Sockets;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// The rate-limit partition for a client address. An IPv4 address is its own partition. An IPv6
/// client is keyed by its /64 prefix: one subscriber or host is normally given a whole /64, and
/// privacy extensions (and any caller who wants to) can pick a fresh address in it for every
/// request, so keying on the full address would hand out a new budget each time. An IPv4-mapped
/// IPv6 address (<c>::ffff:a.b.c.d</c>, how a dual-stack socket reports an IPv4 client) is the
/// IPv4 client it maps, so the same caller has one budget however it is reported.
/// </summary>
internal static class ClientAddressKey
{
    /// <summary>The partition for a request whose client address is not known.</summary>
    public const string Unknown = "unknown";

    /// <summary>A /64 prefix: the first 8 of an IPv6 address's 16 bytes.</summary>
    private const int PrefixBytes = 8;

    public static string For(IPAddress? address)
    {
        if (address is null)
        {
            return Unknown;
        }

        if (address.IsIPv4MappedToIPv6)
        {
            return address.MapToIPv4().ToString();
        }

        if (address.AddressFamily != AddressFamily.InterNetworkV6)
        {
            return address.ToString();
        }

        // Sixteen bytes for any InterNetworkV6 address. The scope id is dropped along with the
        // interface bits: it names an interface on this machine, not the caller.
        var bytes = address.GetAddressBytes();
        Array.Clear(bytes, PrefixBytes, bytes.Length - PrefixBytes);
        return new IPAddress(bytes) + "/64";
    }
}
