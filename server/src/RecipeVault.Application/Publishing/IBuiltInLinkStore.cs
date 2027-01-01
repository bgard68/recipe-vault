namespace RecipeVault.Application.Publishing;

/// <summary>
/// What the owner decided about one recipe that comes with the app.
/// </summary>
/// <param name="RecipeId">The owner's recipe that stands for it; null when none does. It may be gone by now.</param>
/// <param name="Hidden">The owner turned it off: neither the app's version nor theirs is in the demo.</param>
/// <param name="CopiedPhoto">The hash of the app's own photo as it was uploaded for the copy; null when that is not known.</param>
/// <param name="KeepBoth">Recipes of the owner with the same name that they want beside the app's.</param>
public sealed record BuiltInLink(string? RecipeId, bool Hidden, string? CopiedPhoto, IReadOnlyList<string> KeepBoth);

/// <summary>All of one owner's links, by the id of the app's recipe. The owner's id is never sent or logged.</summary>
public sealed record BuiltInLinks(string OwnerId, IReadOnlyDictionary<string, BuiltInLink> Links);

/// <summary>The links with the store's version of them, for a conditional write.</summary>
public sealed record VersionedBuiltInLinks(BuiltInLinks Value, string Version);

/// <summary>
/// Where the links are kept: one document for the whole site, whoever's it is, so that one write changes
/// several of them and every reader sees all of it or nothing.
/// </summary>
public interface IBuiltInLinkStore
{
    Task<VersionedBuiltInLinks?> GetAsync(CancellationToken cancellationToken);

    /// <summary>
    /// Creates the document (<paramref name="replaces"/> null) or replaces that version of it. False, with
    /// nothing written, when another request got there first.
    /// </summary>
    Task<bool> TrySaveAsync(BuiltInLinks links, VersionedBuiltInLinks? replaces, CancellationToken cancellationToken);

    /// <summary>Deletes that version. True when it is gone, also when it already was; false when it changed.</summary>
    Task<bool> TryDeleteAsync(VersionedBuiltInLinks stored, CancellationToken cancellationToken);
}
