namespace RecipeVault.Application.UserDocuments;

public enum UserDocumentSaveStatus
{
    Saved,

    /// <summary>The input breaks one of the document's rules; nothing was written.</summary>
    Invalid,

    /// <summary>The stored document is not at the version the caller expected; nothing was written.</summary>
    Changed,
}

/// <summary>
/// The outcome of a save. <see cref="Version"/> is the saved version, or on
/// <see cref="UserDocumentSaveStatus.Changed"/> the current one (null: there is no document).
/// </summary>
public sealed record UserDocumentSave<T>(UserDocumentSaveStatus Status, T? Document, string? Version, string? Error)
    where T : class;

/// <summary>
/// Reads and saves one kind of per-user document: the same use case for the meal plan and the
/// shopping list, which differ only in their <see cref="UserDocumentKind{TInput, TDocument}"/>.
/// </summary>
public sealed class UserDocumentService<TInput, TDocument>(IUserDocumentStore store, UserDocumentKind<TInput, TDocument> kind)
    where TDocument : class
{
    public const string ChangedMessage = "This was changed in another tab or on another device. Reload and try again.";

    /// <summary>The user's document and its version; the empty document and no version when there is none.</summary>
    public async Task<(TDocument Document, string? Version)> GetAsync(string userId, CancellationToken cancellationToken)
    {
        var stored = await store.GetAsync<TDocument>(userId, kind.Name, cancellationToken);
        return stored is null ? (kind.Empty, null) : (stored.Document, stored.Version);
    }

    /// <summary>
    /// Replaces the whole document if it is still at <paramref name="expectedVersion"/>, null
    /// meaning "there is none yet". One conditional write and no retry: when two callers expect the
    /// same version, exactly one is saved.
    /// </summary>
    public async Task<UserDocumentSave<TDocument>> SaveAsync(
        string userId,
        TInput input,
        string? expectedVersion,
        CancellationToken cancellationToken)
    {
        var built = kind.Build(input);
        if (!built.IsValid)
        {
            return new(UserDocumentSaveStatus.Invalid, null, null, built.Error);
        }

        string? saved;
        if (expectedVersion is null)
        {
            saved = await store.TryCreateAsync(userId, kind.Name, built.Document, cancellationToken);
        }
        else
        {
            // Compared here first, so only a version the store issued is ever sent to it as a
            // condition; the conditional write then catches a change since this read.
            var current = await store.GetAsync<TDocument>(userId, kind.Name, cancellationToken);
            if (!string.Equals(current?.Version, expectedVersion, StringComparison.Ordinal))
            {
                return Changed(current?.Version);
            }

            saved = await store.TryReplaceAsync(userId, kind.Name, built.Document, expectedVersion, cancellationToken);
        }

        if (saved is not null)
        {
            return new(UserDocumentSaveStatus.Saved, built.Document, saved, null);
        }

        var newer = await store.GetAsync<TDocument>(userId, kind.Name, cancellationToken);
        return Changed(newer?.Version);
    }

    private static UserDocumentSave<TDocument> Changed(string? currentVersion) =>
        new(UserDocumentSaveStatus.Changed, null, currentVersion, ChangedMessage);
}
