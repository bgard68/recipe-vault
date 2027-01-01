namespace RecipeVault.Application.Publishing;

/// <summary>
/// One of the owner's recipes that is public, with what the public sees of it. The owner's id is stored
/// to say whose recipe it is, also after the setting names somebody else; it is never sent or logged.
/// </summary>
public sealed record Publication(
    string OwnerId,
    string RecipeId,
    string PublicId,
    bool InDemo,
    bool ForNewAccounts,
    bool IncludesNotes,
    string PublishedAt,
    PublicRecipeContent Content)
{
    /// <summary>
    /// The recipe goes with the app's own photo of the recipe it stands for, which the web app has. True
    /// only without a picture in <see cref="Content"/>. Stored only when it is true.
    /// </summary>
    public bool AppPhoto { get; init; }

    /// <summary>Start of the names of partitions that hold no user's data. Refused as a user id at sign-in.</summary>
    public const string PartitionPrefix = "public:";

    /// <summary>Where a partitioned store keeps every publication, whoever's it is.</summary>
    public const string Partition = PartitionPrefix + "recipes";

    /// <summary>Whether a user id has the form of a public partition's name. Without case, to be strict.</summary>
    public static bool IsPartitionName(string userId) => userId.StartsWith(PartitionPrefix, StringComparison.OrdinalIgnoreCase);
}

/// <summary>A publication with the store's version of it, for a conditional write.</summary>
public sealed record VersionedPublication(Publication Publication, string Version);

/// <summary>The public copy of a picture. <paramref name="Hash"/> names exactly these bytes.</summary>
public sealed record PublicPhoto(string Hash, ReadOnlyMemory<byte> Jpeg);

/// <summary>
/// Where publications are kept: one for a recipe of an owner, and its picture apart from it, so that
/// reading them all reads no picture. The two are written and deleted together.
/// </summary>
public interface IPublicationStore
{
    /// <summary>Every publication, whoever's it is, without the pictures.</summary>
    Task<IReadOnlyList<VersionedPublication>> ListAsync(CancellationToken cancellationToken);

    Task<VersionedPublication?> GetAsync(string ownerId, string recipeId, CancellationToken cancellationToken);

    /// <summary>
    /// Creates the publication (<paramref name="replaces"/> null) or replaces that version of it, with
    /// <paramref name="photo"/>, the picture its content names, or none. All or nothing; false, with
    /// nothing written, when another request got there first.
    /// </summary>
    Task<bool> TrySaveAsync(
        Publication publication, VersionedPublication? replaces, PublicPhoto? photo, CancellationToken cancellationToken);

    /// <summary>Deletes that version, with its picture. True when it is gone, also when it already was; false when it changed.</summary>
    Task<bool> TryDeleteAsync(VersionedPublication stored, CancellationToken cancellationToken);

    /// <summary>The picture stored with a publication; null when there is none.</summary>
    Task<PublicPhoto?> GetPhotoAsync(string ownerId, string recipeId, CancellationToken cancellationToken);
}
