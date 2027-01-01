using RecipeVault.Application.Publishing;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Keeps one owner at <see cref="PublicationLimits.MaxPublications"/>, also when two requests each saw room
/// for one more. First publications go one after the other: each puts in the same document, which the next
/// one has to wait for, and takes it out again in the same transaction, so nobody ever sees it and none is
/// left. What the earlier one stored is then counted by the next.
/// </summary>
internal static class PostgresPublicationLimit
{
    /// <summary>A reserved id as every publication's is, and no publication's: those end in a hash.</summary>
    public const string TurnId = PublicationIds.RecordIdPrefix + "turn";

    /// <summary>
    /// Only matters if one is ever left behind by mistake: no first publication can be made until it has
    /// expired. Longer than a call may take (<see cref="PostgresCallLimit.MaxTime"/>).
    /// </summary>
    public static readonly TimeSpan TurnLifetime = TimeSpan.FromMinutes(1);

    /// <summary>
    /// Adds the publication. False when the recipe has one, or when another request took the last place since
    /// the caller looked; the caller then looks again and finds the reason. The transaction must be abandoned then.
    /// </summary>
    public static async Task<bool> InsertIfRoomAsync(
        DocumentWriter documents, DocumentWrite publication, string ownerId, CancellationToken cancellationToken)
    {
        var turn = new DocumentWrite(TurnId, "publication-turn", "{}", ExpiresAt: documents.Now + TurnLifetime);
        if (!await documents.InsertAsync(turn, cancellationToken))
        {
            throw new InvalidOperationException("The document that publications take turns by was left in the store.");
        }

        if (!await documents.InsertAsync(publication, cancellationToken) || !await HasRoomAsync(documents, ownerId, cancellationToken))
        {
            return false;
        }

        await documents.DeleteAsync(TurnId, cancellationToken);
        return true;
    }

    /// <summary>Counts the new one too. Reads what the publications say only when there are enough of them, of all owners, to matter.</summary>
    private static async Task<bool> HasRoomAsync(DocumentWriter documents, string ownerId, CancellationToken cancellationToken) =>
        await documents.CountAsync(PublicationDocument.PublicationDocType, cancellationToken) <= PublicationLimits.MaxPublications
        || await documents.ListAsync(PublicationDocument.PublicationDocType, cancellationToken)
            .CountAsync(row => PostgresPublicationStore.Read(row).Publication.OwnerId == ownerId, cancellationToken)
            <= PublicationLimits.MaxPublications;
}
