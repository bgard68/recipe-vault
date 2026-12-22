using System.Reflection;
using System.Text.RegularExpressions;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// The commit this API was built from, so a deployment can check that the build it published is the
/// one answering. The .NET SDK writes the <c>SourceRevisionId</c> build property into the assembly's
/// informational version, after a '+'.
/// </summary>
internal static partial class BuildInfo
{
    public const string Unknown = "unknown";

    /// <summary>This build's commit SHA, or <see cref="Unknown"/>.</summary>
    public static string Commit { get; } = CommitFrom(
        typeof(BuildInfo).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion);

    /// <summary>
    /// The SHA in <paramref name="informationalVersion"/> (<c>1.0.0+sha</c>), or <see cref="Unknown"/>
    /// when there is none. Only a commit SHA is ever returned, because this goes in a response header.
    /// </summary>
    internal static string CommitFrom(string? informationalVersion) =>
        ShaSuffix().Match(informationalVersion ?? string.Empty) is { Success: true } match ? match.Groups[1].Value : Unknown;

    // A whole Git SHA: 40 hex digits (SHA-1) or 64 (SHA-256). \z, not $, which allows a line break.
    [GeneratedRegex(@"\+([0-9a-f]{40}|[0-9a-f]{64})\z")]
    private static partial Regex ShaSuffix();
}
