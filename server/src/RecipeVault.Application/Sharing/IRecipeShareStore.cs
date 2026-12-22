namespace RecipeVault.Application.Sharing;

/// <summary>
/// The owner's record that a recipe is shared, and the authority on which link works: the one
/// whose hash is <see cref="TokenHash"/>. <see cref="RecipeCreatedAt"/> ties it to that recipe and
/// not only to its id, because a sample recipe that is deleted and restored gets its old id back.
/// </summary>
public sealed record RecipeShare(string UserId, string RecipeId, string TokenHash, string RecipeCreatedAt);

/// <summary>A share record with the store's version of it, for a conditional write.</summary>
public sealed record VersionedRecipeShare(RecipeShare Share, string Version);

/// <summary>
/// Says whose recipe a link's hash is for. It is only a pointer: on its own it opens nothing. It is
/// kept in a partition named after the hash, which no user's partition can be
/// (<see cref="IsPartitionName"/> is refused as a user id at sign-in).
/// </summary>
public sealed record ShareLookup(string TokenHash, string UserId, string RecipeId)
{
    public const string PartitionPrefix = "share:";

    public string Partition => PartitionFor(TokenHash);

    public static string PartitionFor(string tokenHash) => PartitionPrefix + tokenHash;

    /// <summary>
    /// Whether a user id has the form of a lookup's partition, whatever follows the prefix. Compared
    /// without case, although the store tells case apart: no real user id is lost by being strict.
    /// </summary>
    public static bool IsPartitionName(string userId) =>
        userId.StartsWith(PartitionPrefix, StringComparison.OrdinalIgnoreCase);
}

/// <summary>
/// Where shares are kept: each owner's share records, and the lookups from a link's hash. The two
/// are in different partitions and cannot change in one step; <see cref="RecipeSharingService"/>
/// orders the writes so that no failure leaves a link working or a lookup nobody can find.
/// </summary>
public interface IRecipeShareStore
{
    /// <summary>The user's share record for the recipe, or null when it is not shared.</summary>
    Task<VersionedRecipeShare?> GetAsync(string userId, string recipeId, CancellationToken cancellationToken);

    /// <summary>
    /// Creates the record (<paramref name="version"/> null) or replaces the one at that version.
    /// False, with nothing written, when another request got there first.
    /// </summary>
    Task<bool> TrySaveAsync(RecipeShare share, string? version, CancellationToken cancellationToken);

    /// <summary>Deletes the record at that version. True when it is gone, also when it already was; false when it changed.</summary>
    Task<bool> TryDeleteAsync(string userId, string recipeId, string version, CancellationToken cancellationToken);

    /// <summary>The ids of the recipes the user has a share record for.</summary>
    Task<IReadOnlyList<string>> ListRecipeIdsAsync(string userId, CancellationToken cancellationToken);

    /// <summary>
    /// Adds a lookup that the store itself deletes after <see cref="PendingLifetime"/> unless
    /// <see cref="ConfirmLookupAsync"/> makes it permanent, so one left by a failure cleans itself up.
    /// </summary>
    Task AddPendingLookupAsync(ShareLookup lookup, CancellationToken cancellationToken);

    /// <summary>
    /// Makes a pending lookup permanent. Never creates one: false when it is no longer there,
    /// because another request replaced the link or turned it off meanwhile.
    /// </summary>
    Task<bool> ConfirmLookupAsync(ShareLookup lookup, CancellationToken cancellationToken);

    Task<ShareLookup?> GetLookupAsync(string tokenHash, CancellationToken cancellationToken);

    /// <summary>Deletes the lookup; one that is already gone is not an error.</summary>
    Task DeleteLookupAsync(string tokenHash, CancellationToken cancellationToken);

    /// <summary>Far longer than one request takes, and short enough that a leftover does not stay.</summary>
    static readonly TimeSpan PendingLifetime = TimeSpan.FromHours(1);
}
