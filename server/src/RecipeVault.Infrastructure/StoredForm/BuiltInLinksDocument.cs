using RecipeVault.Application.Publishing;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>
/// The links as stored. <see cref="UserId"/> is the partition, so here it holds
/// <see cref="Publication.Partition"/> and the user is in <see cref="OwnerId"/>.
/// </summary>
internal sealed record BuiltInLinksDocument(
    string Id,
    string UserId,
    string DocType,
    string OwnerId,
    IReadOnlyDictionary<string, StoredDocument<StoredBuiltInLink>?> Links) : IStoredBlank
{
    /// <summary>No publication has it: theirs end in a hash.</summary>
    public const string DocumentId = PublicationIds.RecordIdPrefix + "builtins";

    public const string LinksDocType = "builtin-links";

    /// <summary>Belongs to nobody, so one without its owner counts as empty.</summary>
    public static object Blank => new BuiltInLinksDocument(
        Id: "", UserId: "", DocType: "", OwnerId: "", new Dictionary<string, StoredDocument<StoredBuiltInLink>?>());

    public static BuiltInLinksDocument From(BuiltInLinks links, IReadOnlyDictionary<string, StoredDocument<StoredBuiltInLink>?>? before) => new(
        DocumentId, Publication.Partition, LinksDocType, links.OwnerId, StoredBuiltInLink.From(links, before));

    public BuiltInLinks ToLinks() => new(OwnerId, StoredBuiltInLink.Read(Links));
}
