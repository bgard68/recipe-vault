namespace RecipeVault.Application.UserDocuments;

/// <summary>
/// A stored document with the store's version of it: a strong HTTP entity tag, quoted, that
/// changes on every write (a Cosmos ETag, or a random one in the local file).
/// </summary>
public sealed record VersionedUserDocument<T>(T Document, string Version);

/// <summary>
/// Documents a user has one of each kind of (the meal plan, the shopping list). They are not
/// recipes: no recipe operation reads, lists, counts, changes or deletes one. Every write is
/// conditional, so two writers can never overwrite each other unseen.
/// </summary>
public interface IUserDocumentStore
{
    /// <summary>The user's document of this kind, or null when there is none.</summary>
    Task<VersionedUserDocument<T>?> GetAsync<T>(string userId, string kind, CancellationToken cancellationToken)
        where T : class;

    /// <summary>Saves the first document of this kind and returns its version; null when one exists already.</summary>
    Task<string?> TryCreateAsync<T>(string userId, string kind, T document, CancellationToken cancellationToken)
        where T : class;

    /// <summary>
    /// Replaces the document if it is still at <paramref name="version"/> and returns the new
    /// version; null when it has changed or is gone.
    /// </summary>
    Task<string?> TryReplaceAsync<T>(string userId, string kind, T document, string version, CancellationToken cancellationToken)
        where T : class;

    /// <summary>
    /// Deletes the user's document of this kind, whatever its version, for "delete my data".
    /// Nothing happens when there is none, so it is safe to repeat.
    /// </summary>
    Task DeleteAsync(string userId, string kind, CancellationToken cancellationToken);
}
