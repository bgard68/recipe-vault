using RecipeVault.Application.Publishing;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>
/// A publication as stored. <see cref="UserId"/> is the partition, so here it holds
/// <see cref="Publication.Partition"/> and the user is in <see cref="OwnerId"/>.
/// </summary>
internal sealed record PublicationDocument(
    string Id,
    string UserId,
    string DocType,
    string OwnerId,
    string RecipeId,
    string PublicId,
    bool InDemo,
    bool ForNewAccounts,
    bool IncludesNotes,
    string PublishedAt,
    PublicRecipeContent Content,
    bool? AppPhoto) : IStoredBlank
{
    public const string PublicationDocType = "publication";

    private static readonly PublicRecipeContent BlankContent = (PublicRecipeContent)StoredDefaults.Of(typeof(PublicRecipeContent))!;

    /// <summary>Belongs to nobody, so one without its owner is never shown.</summary>
    public static object Blank => new PublicationDocument(
        Id: "", UserId: "", DocType: "", OwnerId: "", RecipeId: "", PublicId: "",
        InDemo: false, ForNewAccounts: false, IncludesNotes: false, PublishedAt: "", BlankContent, AppPhoto: null);

    public static PublicationDocument From(string id, Publication publication) => new(
        id,
        Publication.Partition,
        PublicationDocType,
        publication.OwnerId,
        publication.RecipeId,
        publication.PublicId,
        publication.InDemo,
        publication.ForNewAccounts,
        publication.IncludesNotes,
        publication.PublishedAt,
        publication.Content,
        publication.AppPhoto ? true : null);

    public Publication ToPublication() =>
        new(OwnerId, RecipeId, PublicId, InDemo, ForNewAccounts, IncludesNotes, PublishedAt, Content) { AppPhoto = AppPhoto == true };
}
