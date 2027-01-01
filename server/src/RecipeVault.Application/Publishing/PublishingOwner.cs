namespace RecipeVault.Application.Publishing;

/// <summary>
/// The one account that may make its recipes public, from a setting that can change while the app runs.
/// Blank means nobody: publishing is off, and nothing is public. Its id is never logged and never sent.
/// </summary>
public sealed class PublishingOwner(Func<string?> configuredUserId)
{
    /// <summary>The owner's user id; null while publishing is off.</summary>
    public string? UserId => configuredUserId() is { } userId && !string.IsNullOrWhiteSpace(userId) ? userId : null;

    /// <summary>
    /// Whether this is the owner. Never true for someone who is not signed in: their id is empty, and
    /// an empty setting names nobody.
    /// </summary>
    public bool IsOwner(string userId) => UserId is { } owner && string.Equals(owner, userId, StringComparison.Ordinal);
}
