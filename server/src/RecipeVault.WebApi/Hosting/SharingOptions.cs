using System.Diagnostics.CodeAnalysis;
using System.Text.RegularExpressions;
using RecipeVault.Application.Sharing;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// The <c>Sharing</c> configuration section. Sharing is on only with a valid
/// <see cref="ReportEmail"/> and <see cref="Enabled"/> left at true. While it is off no link opens
/// and none can be made, but nothing stored is touched, so turning it on again brings the links
/// back; ending the sharing of a recipe works either way. A mistake in any setting turns sharing
/// off with a warning, and never stops the API.
/// </summary>
public sealed partial class SharingOptions
{
    public const string SectionName = "Sharing";

    /// <summary>The longest address a mail server has to accept.</summary>
    private const int MaxEmailLength = 254;

    /// <summary>About 6,500 characters of setting. Our own limit: Microsoft's documentation names none.</summary>
    internal const int MaxBlockedLinks = 100;

    /// <summary>A SHA-256 hash in hex.</summary>
    private const int HashLength = 64;

    /// <summary>Null when <see cref="BlockedLinks"/> is not valid.</summary>
    private HashSet<string>? _blockedHashes = [];

    /// <summary>
    /// A pause switch: anything but <c>true</c> pauses sharing. Text rather than a bool, because a
    /// bool set to "off" would stop the whole API at its next start instead of pausing sharing.
    /// </summary>
    public string Enabled { get; set; } = bool.TrueString;

    /// <summary>
    /// Where readers report a shared recipe. Shown to everyone who opens a link, in a mailto: link, so
    /// only plain addresses are accepted: nothing that could add a header or a recipient there.
    /// Never in the repository; empty means sharing is off.
    /// </summary>
    public string ReportEmail { get; set; } = string.Empty;

    /// <summary>
    /// The links the site's owner has taken down: the SHA-256 hashes of their tokens
    /// (<see cref="ShareToken.Hash"/>), 64 hex characters each, separated by commas. One entry that is
    /// anything else, or more than <see cref="MaxBlockedLinks"/>, turns sharing off: skipping it would
    /// leave the link it was meant for open. Never logged, because someone may paste a whole link here.
    /// </summary>
    public string? BlockedLinks
    {
        get;
        set
        {
            field = value;
            _blockedHashes = ParseHashes(value);
        }
    }

    /// <summary>
    /// The list was given as <c>BlockedLinks:0</c>, <c>:1</c> and so on, which binding to one text
    /// ignores: a mistake like any other, or those links would stay open without a warning.
    /// </summary>
    internal bool BlockedLinksInParts { get; set; }

    /// <summary>How many different links are blocked; 0 when the list is not valid.</summary>
    internal int BlockedLinkCount => _blockedHashes?.Count ?? 0;

    /// <summary>Whether the link with this token was taken down. Needs no store.</summary>
    internal bool IsBlocked(string token) => _blockedHashes is { Count: > 0 } hashes && hashes.Contains(ShareToken.Hash(token));

    /// <summary>Whether sharing is on, with the address to report to when it is.</summary>
    public bool IsOn([NotNullWhen(true)] out string? reportEmail)
    {
        reportEmail = bool.TryParse(Enabled, out var enabled) && enabled && HasValidReportEmail && HasValidBlockedLinks
            ? ReportEmail
            : null;
        return reportEmail is not null;
    }

    /// <summary>
    /// Where signed-in users write about their account or their privacy: the same address, or null
    /// when it is empty or not valid. Pausing sharing does not take it away.
    /// </summary>
    public string? ContactEmail => HasValidReportEmail ? ReportEmail : null;

    /// <summary>
    /// What is wrong with the settings and what that turns off, to log at start: the setting's name and
    /// never its value, which may be someone's address. An empty address is not a mistake; it is how
    /// sharing is off. Only a wrong address also takes away <see cref="ContactEmail"/>.
    /// </summary>
    public IEnumerable<string> Problems()
    {
        if (!string.IsNullOrEmpty(ReportEmail) && !HasValidReportEmail)
        {
            yield return "Sharing:ReportEmail is set but is not a plain email address, so sharing recipes is off and signed-in users get no contact address";
        }

        if (!bool.TryParse(Enabled, out _))
        {
            yield return "Sharing:Enabled is neither true nor false, so sharing recipes is off";
        }

        if (!HasValidBlockedLinks)
        {
            yield return "Sharing:BlockedLinks has an invalid entry or too many entries, so sharing recipes is off";
        }
    }

    /// <summary>The hashes in the list, in the spelling of <see cref="ShareToken.Hash"/>, or null when the list is not valid.</summary>
    private static HashSet<string>? ParseHashes(string? list)
    {
        if (string.IsNullOrWhiteSpace(list))
        {
            return [];
        }

        // One part more than allowed is enough to see that there are too many.
        var entries = list.Split(',', MaxBlockedLinks + 1, StringSplitOptions.TrimEntries);
        return entries.Length <= MaxBlockedLinks && entries.All(e => e.Length == HashLength && e.All(char.IsAsciiHexDigit))
            ? entries.Select(e => e.ToLowerInvariant()).ToHashSet(StringComparer.Ordinal)
            : null;
    }

    private bool HasValidBlockedLinks => _blockedHashes is not null && !BlockedLinksInParts;

    private bool HasValidReportEmail =>
        ReportEmail is { Length: > 0 and <= MaxEmailLength } && PlainAddress().IsMatch(ReportEmail);

    // \z, not $: '$' also matches before a final newline. No part can match what the next one
    // starts with, so there is nothing to backtrack over.
    [GeneratedRegex(@"\A[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\z", RegexOptions.CultureInvariant)]
    private static partial Regex PlainAddress();
}
