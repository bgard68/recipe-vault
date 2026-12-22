using System.Diagnostics.CodeAnalysis;
using System.Text.RegularExpressions;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// The <c>Sharing</c> configuration section. Sharing is on only with a valid
/// <see cref="ReportEmail"/> and <see cref="Enabled"/> left at true. While it is off no link opens
/// and none can be made, but nothing stored is touched, so turning it on again brings the links
/// back; ending the sharing of a recipe works either way. A mistake in either setting turns sharing
/// off with a warning, and never stops the API.
/// </summary>
public sealed partial class SharingOptions
{
    public const string SectionName = "Sharing";

    /// <summary>The longest address a mail server has to accept.</summary>
    private const int MaxEmailLength = 254;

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

    /// <summary>Whether sharing is on, with the address to report to when it is.</summary>
    public bool IsOn([NotNullWhen(true)] out string? reportEmail)
    {
        reportEmail = bool.TryParse(Enabled, out var enabled) && enabled && HasValidReportEmail ? ReportEmail : null;
        return reportEmail is not null;
    }

    /// <summary>
    /// What is wrong with the settings, to log at start: the setting's name and never its value,
    /// which may be someone's address. An empty address is not a mistake; it is how sharing is off.
    /// </summary>
    public IEnumerable<string> Problems()
    {
        if (!string.IsNullOrEmpty(ReportEmail) && !HasValidReportEmail)
        {
            yield return "Sharing:ReportEmail is set but is not a plain email address";
        }

        if (!bool.TryParse(Enabled, out _))
        {
            yield return "Sharing:Enabled is neither true nor false";
        }
    }

    private bool HasValidReportEmail =>
        ReportEmail is { Length: > 0 and <= MaxEmailLength } && PlainAddress().IsMatch(ReportEmail);

    // \z, not $: '$' also matches before a final newline. No part can match what the next one
    // starts with, so there is nothing to backtrack over.
    [GeneratedRegex(@"\A[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\z", RegexOptions.CultureInvariant)]
    private static partial Regex PlainAddress();
}
